import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PmsClient } from './pmsClient';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

const channelInput = z.object({
  name: z.string().min(1),
  ota: z.enum(['booking_com', 'expedia', 'airbnb', 'gds', 'corporate'])
});

const listingInput = z.object({
  channelId: z.string().uuid(),
  hotelId: z.string().uuid(),
  roomTypeId: z.string().uuid(),
  externalCode: z.string().min(1)
});

const otaBookingInput = z.object({
  externalCode: z.string().min(1),
  hotelId: z.string().uuid(),
  roomTypeId: z.string().uuid(),
  checkIn: isoDate,
  checkOut: isoDate,
  adults: z.coerce.number().int().min(1).default(2),
  children: z.coerce.number().int().min(0).default(0),
  guest: z.object({
    email: z.string().email(),
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    phone: z.string().optional(),
    language: z.string().default('en')
  })
});

interface Channel {
  id: string;
  name: string;
  ota: string;
  createdAt: string;
}

interface Listing {
  id: string;
  channelId: string;
  hotelId: string;
  roomTypeId: string;
  externalCode: string;
}

export function buildApp(pms: PmsClient): FastifyInstance {
  const app = Fastify({ logger: false });

  const channels = new Map<string, Channel>();
  const processedExternalCodes = new Set<string>();

  app.get('/healthz', async () => ({
    status: 'ok',
    service: 'channel-manager',
    channels: channels.size
  }));

  app.post<{ Body: unknown }>('/channels', async (request, reply) => {
    const input = channelInput.parse(request.body);
    const channel: Channel = { id: randomUUID(), ...input, createdAt: new Date().toISOString() };
    channels.set(channel.id, channel);
    return reply.code(201).send(channel);
  });

  app.get('/channels', async () => Array.from(channels.values()));

  app.post<{ Body: unknown }>('/listings', async (request, reply) => {
    const input = listingInput.parse(request.body);
    if (!channels.has(input.channelId)) {
      return reply.code(404).send({ error: 'not_found', message: `channel ${input.channelId} not found` });
    }
    return reply.code(201).send({ id: randomUUID(), ...input });
  });

  app.get('/listings', async () =>
    Array.from(channels.entries()).map(([channelId, channel]) => ({ channelId, name: channel.name, ota: channel.ota }))
  );

  app.post<{ Params: { channelId: string }; Body: unknown }>('/webhooks/:channelId/bookings', async (request, reply) => {
    const channelId = request.params.channelId;
    const channel = channels.get(channelId);
    if (!channel) {
      return reply.code(404).send({ error: 'not_found', message: `channel ${channelId} not found` });
    }
    const input = otaBookingInput.parse(request.body);

    if (processedExternalCodes.has(input.externalCode)) {
      return reply.code(200).send({ status: 'duplicate_ignored', externalCode: input.externalCode });
    }

    const guest = await pms.request<{ id: string }>('POST', `/hotels/${input.hotelId}/guests`, {
      email: input.guest.email,
      firstName: input.guest.firstName,
      lastName: input.guest.lastName,
      phone: input.guest.phone ?? null,
      language: input.guest.language
    });

    const reservation = await pms.request<{ code: string }>('POST', `/hotels/${input.hotelId}/reservations`, {
      guestId: guest.id,
      roomTypeId: input.roomTypeId,
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      adults: input.adults,
      children: input.children,
      channel: channel.ota
    });

    processedExternalCodes.add(input.externalCode);
    return reply.code(201).send({
      status: 'created',
      otaReference: input.externalCode,
      pmsReservationCode: reservation.code,
      channel: channel.name
    });
  });

  app.setErrorHandler((error, request, reply) => {
    const err = error as Error & { statusCode?: number; code?: string };
    if (err.name === 'ZodError') {
      return reply.code(400).send({ error: 'validation_error', message: err.message });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: err.code ?? 'bad_request', message: err.message });
    }
    request.log.error(error);
    return reply.code(500).send({ error: 'internal_error', message: 'unexpected server error' });
  });

  return app;
}
