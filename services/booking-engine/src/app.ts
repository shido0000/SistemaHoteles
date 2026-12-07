import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { quoteStay } from '@sistema/shared';
import { cachedJson, MemoryCache, type Cache } from '@sistema/service-kit';
import { PmsClient } from './pmsClient';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

const quoteQuery = z.object({
  hotelId: z.string().uuid(),
  from: isoDate,
  to: isoDate,
  roomTypeId: z.string().uuid().optional()
});

const bookingInput = z.object({
  hotelId: z.string().uuid(),
  roomTypeId: z.string().uuid(),
  ratePlanId: z.string().uuid().optional(),
  checkIn: isoDate,
  checkOut: isoDate,
  adults: z.coerce.number().int().min(1).default(2),
  children: z.coerce.number().int().min(0).default(0),
  guest: z.object({
    email: z.string().email(),
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    phone: z.string().optional(),
    language: z.string().default('es')
  })
});

interface RatePlanRow {
  id: string;
  room_type_id: string;
  code: string;
  name: string;
  base_price_cents: number;
}

interface RoomTypeAvailability {
  id: string;
  code: string;
  totalRooms: number;
  nights: Array<{ date: string; available: number }>;
}

export function buildApp(pms: PmsClient, cache: Cache = new MemoryCache()): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get('/healthz', async () => ({ status: 'ok', service: 'booking-engine' }));

  app.get<{ Querystring: unknown }>('/quote', async (request, reply) => {
    const query = quoteQuery.parse(request.query);
    const payload = await cachedJson(
      cache,
      `quote:${query.hotelId}:${query.from}:${query.to}:${query.roomTypeId ?? '*'}`,
      30,
      async () => {
        const hotel = (await pms.hotel(query.hotelId)) as { currency?: string };
        const [availability, ratePlans] = await Promise.all([
          pms.availability(query.hotelId, query.from, query.to),
          pms.ratePlans(query.hotelId)
        ]);
        return { hotel, availability, ratePlans };
      }
    );
    const hotel = payload.hotel as { currency?: string };
    const roomTypesRaw = (payload.availability as { roomTypes?: unknown[] }).roomTypes ?? [];

    const roomTypes = roomTypesRaw as unknown as RoomTypeAvailability[];
    const plans = (payload.ratePlans ?? []) as unknown as RatePlanRow[];

    const quotes = roomTypes
      .filter((rt) => !query.roomTypeId || rt.id === query.roomTypeId)
      .map((rt) => {
        const plan = plans.find((p) => p.room_type_id === rt.id);
        const bookable = rt.nights.every((n) => n.available > 0) && Boolean(plan);
        const quote = plan
          ? quoteStay(plan.base_price_cents, query.from, query.to, hotel.currency ?? 'EUR')
          : null;
        return {
          roomTypeId: rt.id,
          roomTypeCode: rt.code,
          bookable,
          ratePlanId: plan?.id ?? null,
          ratePlanCode: plan?.code ?? null,
          quote
        };
      });

    return reply.send({ hotelId: query.hotelId, from: query.from, to: query.to, quotes });
  });

  app.post<{ Body: unknown }>('/bookings', async (request, reply) => {
    const input = bookingInput.parse(request.body);
    const guest = await pms.request<{ id: string }>('POST', `/hotels/${input.hotelId}/guests`, {
      email: input.guest.email,
      firstName: input.guest.firstName,
      lastName: input.guest.lastName,
      phone: input.guest.phone ?? null,
      language: input.guest.language
    });

    const reservation = await pms.createReservation(input.hotelId, {
      guestId: guest.id,
      roomTypeId: input.roomTypeId,
      ratePlanId: input.ratePlanId,
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      adults: input.adults,
      children: input.children,
      channel: 'direct'
    });

    return reply.code(201).send({
      reservationCode: reservation.code,
      status: reservation.status,
      totalCents: reservation.totalCents,
      currency: reservation.currency
    });
  });

  app.get<{ Params: { code: string } }>('/bookings/:code', async (request) => {
    return pms.reservation(request.params.code);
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
