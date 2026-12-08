import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PmsClient } from './pmsClient';
import { buildIcs, parseIcs } from './ical';
import { buildBookingXml } from './bookingXml';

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

  app.addContentTypeParser(['text/calendar', 'text/plain'], { parseAs: 'string' }, (_req, body, done) => {
    done(null, body);
  });

  const channels = new Map<string, Channel>();
  const listings = new Map<string, Listing>();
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
    const listing: Listing = { id: randomUUID(), ...input };
    listings.set(listing.id, listing);
    return reply.code(201).send(listing);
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

  app.get<{ Params: { channelId: string } }>('/channels/:channelId/ical.ics', async (request, reply) => {
    const channel = channels.get(request.params.channelId);
    if (!channel) return reply.code(404).send({ error: 'not_found', message: `channel ${request.params.channelId} not found` });
    const channelListings = Array.from(listings.values()).filter((l) => l.channelId === channel.id);
    if (channelListings.length === 0) {
      return reply.code(404).send({ error: 'not_found', message: 'channel has no listings' });
    }
    const hotelId = channelListings[0].hotelId;
    const reservations = await pms.request<Array<Record<string, unknown>>>('GET', `/hotels/${hotelId}/reservations`);
    const guests = new Map<string, Record<string, unknown>>();
    const events: Array<{ uid: string; summary: string; checkIn: string; checkOut: string; guestName?: string; guestEmail?: string }> = [];
    for (const r of reservations) {
      if (['cancelled', 'pending'].includes(String(r.status))) continue;
      const guestId = String(r.guestId);
      if (!guests.has(guestId)) {
        guests.set(guestId, await pms.request<Record<string, unknown>>('GET', `/guests/${guestId}`).catch(() => ({})));
      }
      const guest = guests.get(guestId) ?? {};
      events.push({
        uid: `SH-${String(r.code)}@sistemahoteles`,
        summary: String(r.code),
        checkIn: String(r.checkIn),
        checkOut: String(r.checkOut),
        guestName: [guest.first_name, guest.last_name].filter(Boolean).join(' ') || undefined,
        guestEmail: guest.email ? String(guest.email) : undefined
      });
    }
    reply.header('content-type', 'text/calendar; charset=utf-8');
    return buildIcs(channel.name, events);
  });

  app.post<{ Params: { channelId: string }; Body: unknown }>('/channels/:channelId/ical/import', async (request, reply) => {
    const channel = channels.get(request.params.channelId);
    if (!channel) return reply.code(404).send({ error: 'not_found', message: `channel ${request.params.channelId} not found` });
    const channelListings = Array.from(listings.values()).filter((l) => l.channelId === channel.id);
    if (channelListings.length === 0) {
      return reply.code(404).send({ error: 'not_found', message: 'channel has no listings' });
    }
    const listing = channelListings[0];
    const body = typeof request.body === 'string' ? request.body : '';
    const events = parseIcs(body);
    const created: string[] = [];
    const skipped: string[] = [];
    for (const event of events) {
      if (processedExternalCodes.has(event.uid)) {
        skipped.push(event.uid);
        continue;
      }
      const email = event.guestEmail ?? `${event.uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 20) || 'icalguest'}@import.airbnb`;
      const guest = await pms.request<{ id: string }>('POST', `/hotels/${listing.hotelId}/guests`, {
        email,
        firstName: event.summary.split(' ')[0] ?? 'Airbnb',
        lastName: 'Guest',
        language: 'en'
      });
      const reservation = await pms.request<{ code: string }>('POST', `/hotels/${listing.hotelId}/reservations`, {
        guestId: guest.id,
        roomTypeId: listing.roomTypeId,
        checkIn: event.checkIn,
        checkOut: event.checkOut,
        adults: 2,
        children: 0,
        channel: 'airbnb'
      });
      processedExternalCodes.add(event.uid);
      created.push(reservation.code);
    }
    reply.code(200);
    return { imported: created.length, created, skipped };
  });

  app.post<{ Params: { channelId: string }; Body: unknown }>('/channels/:channelId/push-availability', async (request, reply) => {
    const channel = channels.get(request.params.channelId);
    if (!channel) return reply.code(404).send({ error: 'not_found', message: `channel ${request.params.channelId} not found` });
    const input = z
      .object({
        hotelId: z.string().uuid(),
        roomTypeId: z.string().uuid(),
        hotelCode: z.string().min(1),
        roomTypeCode: z.string().min(1),
        days: z
          .array(
            z.object({
              date: isoDate,
              available: z.coerce.number().int().min(0),
              priceCents: z.coerce.number().int().min(0).nullable().default(null),
              minStay: z.coerce.number().int().min(1).optional(),
              closed: z.boolean().default(false)
            })
          )
          .min(1)
      })
      .parse(request.body);
    const xml = buildBookingXml(
      input.hotelCode,
      input.roomTypeCode,
      input.days.map((d) => ({ ...d, roomTypeId: input.roomTypeId }))
    );
    const endpoint = process.env.BOOKING_XML_ENDPOINT;
    if (!endpoint) {
      return { mode: 'mock', days: input.days.length, xmlBytes: Buffer.byteLength(xml) };
    }
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/xml; charset=utf-8' },
      body: xml
    });
    if (!res.ok) {
      return reply.code(502).send({ error: 'channel_error', message: `booking xml endpoint ${res.status}` });
    }
    return { mode: 'real', days: input.days.length, response: (await res.text()).slice(0, 300) };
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
