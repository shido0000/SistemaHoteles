import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { quoteStay, nightsBetween } from '@sistema/shared';
import { cachedJson, MemoryCache, type Cache, Db, ValidationError, NotFoundError, cast } from '@sistema/service-kit';
import { PmsClient } from './pmsClient';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

const quoteQuery = z.object({
  hotelId: z.string().uuid(),
  from: isoDate,
  to: isoDate,
  roomTypeId: z.string().uuid().optional(),
  promoCode: z.string().min(1).optional()
});

const bookingInput = z.object({
  hotelId: z.string().uuid(),
  roomTypeId: z.string().uuid(),
  ratePlanId: z.string().uuid().optional(),
  checkIn: isoDate,
  checkOut: isoDate,
  adults: z.coerce.number().int().min(1).default(2),
  children: z.coerce.number().int().min(0).default(0),
  promoCode: z.string().min(1).optional(),
  depositPct: z.coerce.number().int().min(1).max(100).optional(),
  guest: z.object({
    email: z.string().email(),
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    phone: z.string().optional(),
    language: z.string().default('es')
  })
});

interface PromoRow {
  id: string;
  code: string;
  pct_off: number | null;
  cents_off: number | null;
  valid_from: string | null;
  valid_to: string | null;
  max_redemptions: number | null;
  redemptions: number;
}

async function findValidPromo(db: Db, hotelId: string, code: string, stayDate: string): Promise<PromoRow | null> {
  const promo = await db.queryOne<PromoRow>(
    'SELECT * FROM promocodes WHERE hotel_id = $1 AND code = $2 AND active',
    [hotelId, code.toUpperCase()]
  );
  if (!promo) return null;
  if (promo.valid_from && stayDate < promo.valid_from) return null;
  if (promo.valid_to && stayDate > promo.valid_to) return null;
  if (promo.max_redemptions !== null && promo.redemptions >= promo.max_redemptions) return null;
  return promo;
}

function promoDiscountCents(promo: PromoRow, totalCents: number): number {
  let discount = 0;
  if (promo.pct_off !== null) discount = Math.round((totalCents * promo.pct_off) / 100);
  if (promo.cents_off !== null) discount = promo.cents_off;
  return Math.min(discount, totalCents);
}



interface RatePlanRow {
  id: string;
  room_type_id: string;
  code: string;
  name: string;
  base_price_cents: number;
  min_stay?: number | null;
  closed_to_arrival?: boolean | null;
}

interface RoomTypeAvailability {
  id: string;
  code: string;
  totalRooms: number;
  nights: Array<{ date: string; available: number }>;
}

interface RestrictionRow {
  roomTypeId: string | null;
  fromDate: string;
  toDate: string;
  minStay: number | null;
  closedToArrival: boolean;
  closedToDeparture: boolean;
}

function findRestrictionViolation(
  rows: RestrictionRow[],
  roomTypeId: string,
  arrival: string,
  departure: string,
  nights: number,
  planMinStay: number | null,
  planClosedToArrival: boolean
): { code: string; minStay: number | null } | null {
  const applicable = rows.filter((r) => !r.roomTypeId || r.roomTypeId === roomTypeId);
  const covers = (r: RestrictionRow, date: string) => r.fromDate <= date && date <= r.toDate;
  if (planClosedToArrival || applicable.some((r) => r.closedToArrival && covers(r, arrival))) {
    return { code: 'closed_to_arrival', minStay: null };
  }
  if (applicable.some((r) => r.closedToDeparture && covers(r, departure))) {
    return { code: 'closed_to_departure', minStay: null };
  }
  const minStays = [
    ...(planMinStay && planMinStay > 1 ? [planMinStay] : []),
    ...applicable.filter((r) => covers(r, arrival) && r.minStay !== null).map((r) => r.minStay as number)
  ];
  const required = minStays.length > 0 ? Math.max(...minStays) : 0;
  if (required > nights) {
    return { code: 'min_stay', minStay: required };
  }
  return null;
}

interface PaymentIntent {
  id: string;
  status: string;
  amount_cents: number;
  currency: string;
}

export function buildApp(pms: PmsClient, db?: Db, cache: Cache = new MemoryCache(), paymentsBaseUrl?: string): FastifyInstance {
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
        const [availability, ratePlans, rateCalendar, restrictionRows] = await Promise.all([
          pms.availability(query.hotelId, query.from, query.to),
          pms.ratePlans(query.hotelId),
          pms.rateCalendar(query.hotelId, query.from, query.to).catch(() => []),
          pms.restrictions(query.hotelId, query.from, query.to).catch(() => [])
        ]);
        return { hotel, availability, ratePlans, rateCalendar, restrictions: restrictionRows };
      }
    );
    const hotel = payload.hotel as { currency?: string };
    const roomTypesRaw = (payload.availability as { roomTypes?: unknown[] }).roomTypes ?? [];

    const roomTypes = roomTypesRaw as unknown as RoomTypeAvailability[];
    const plans = (payload.ratePlans ?? []) as unknown as RatePlanRow[];
    const calendar = (payload.rateCalendar ?? []) as unknown as Array<{ roomTypeId: string; date: string; priceCents: number }>;
    const calendarByType = new Map<string, Map<string, number>>();
    for (const entry of calendar) {
      const byDate = calendarByType.get(entry.roomTypeId) ?? new Map<string, number>();
      byDate.set(entry.date, entry.priceCents);
      calendarByType.set(entry.roomTypeId, byDate);
    }
    const stayNights = nightsBetween(query.from, query.to);

    const promo = db && query.promoCode
      ? await findValidPromo(db, query.hotelId, query.promoCode, query.from).catch(() => null)
      : null;

    const restrictions = (payload.restrictions ?? []) as unknown as RestrictionRow[];

    const quotes = roomTypes
      .filter((rt) => !query.roomTypeId || rt.id === query.roomTypeId)
      .map((rt) => {
        const plan = plans.find((p) => p.room_type_id === rt.id);
        const violation = findRestrictionViolation(
          restrictions,
          rt.id,
          query.from,
          query.to,
          stayNights.length,
          plan?.min_stay ? Number(plan.min_stay) : null,
          Boolean(plan?.closed_to_arrival)
        );
        const bookable = rt.nights.every((n) => n.available > 0) && Boolean(plan) && !violation;
        const byDate = calendarByType.get(rt.id);
        let quote = plan
          ? quoteStay(plan.base_price_cents, query.from, query.to, hotel.currency ?? 'EUR')
          : null;
        if (quote && plan && byDate && byDate.size > 0) {
          const subtotal = stayNights.reduce((acc, night) => acc + (byDate.get(night) ?? plan.base_price_cents), 0);
          quote = { ...quote, subtotalCents: subtotal };
        }
        if (quote && promo) {
          const discount = promoDiscountCents(promo, quote.subtotalCents);
          quote = { ...quote, subtotalCents: quote.subtotalCents - discount };
        }
        return {
          roomTypeId: rt.id,
          roomTypeCode: rt.code,
          bookable,
          restriction: violation,
          ratePlanId: plan?.id ?? null,
          ratePlanCode: plan?.code ?? null,
          promoApplied: quote && promo ? { code: promo.code, pctOff: promo.pct_off ?? null, centsOff: promo.cents_off ?? null } : null,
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

    let discountCents = 0;
    if (db && input.promoCode) {
      const promo = await findValidPromo(db, input.hotelId, input.promoCode, input.checkIn).catch(() => null);
      if (promo) {
        discountCents = promoDiscountCents(promo, Number(reservation.totalCents ?? 0));
        if (discountCents > 0) {
          await pms
            .request('POST', `/reservations/${reservation.code}/charges`, {
              description: `Descuento promoción ${promo.code}`,
              amountCents: -discountCents
            })
            .catch(() => undefined);
        }
        await db.query('UPDATE promocodes SET redemptions = redemptions + 1 WHERE id = $1', [promo.id]);
      }
    }

    let paymentIntent: PaymentIntent | null = null;
    if (input.depositPct && paymentsBaseUrl) {
      const netTotalCents = Math.max(0, Number(reservation.totalCents ?? 0) - discountCents);
      const depositCents = Math.round((netTotalCents * input.depositPct) / 100);
      if (depositCents > 0) {
        paymentIntent = await fetch(`${paymentsBaseUrl}/intents`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            reservationCode: reservation.code,
            hotelId: input.hotelId,
            amountCents: depositCents,
            currency: reservation.currency ?? 'EUR'
          })
        })
          .then((r) => (r.ok ? (r.json() as Promise<PaymentIntent>) : null))
          .catch(() => null);
      }
    }

    return reply.code(201).send({
      reservationCode: reservation.code,
      status: reservation.status,
      totalCents: reservation.totalCents,
      currency: reservation.currency,
      discountCents,
      depositPct: input.depositPct ?? null,
      paymentIntent
    });
  });

  app.get<{ Params: { code: string } }>('/bookings/:code', async (request) => {
    return pms.reservation(request.params.code);
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/waitlist', async (request, reply) => {
    const result = await pms.request<Record<string, unknown>>('POST', `/hotels/${request.params.hotelId}/waitlist`, request.body);
    reply.code(201);
    return result;
  });

  if (!db) return app;

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/promocodes', async (request, reply) => {
    const input = z
      .object({
        code: z.string().min(3).max(40),
        pctOff: z.coerce.number().int().min(1).max(100).optional(),
        centsOff: z.coerce.number().int().min(1).optional(),
        validFrom: isoDate.optional(),
        validTo: isoDate.optional(),
        maxRedemptions: z.coerce.number().int().min(1).optional()
      })
      .refine((v) => v.pctOff !== undefined || v.centsOff !== undefined, { message: 'pctOff or centsOff required' })
      .parse(request.body ?? {});
    const row = await db.queryOne(
      'INSERT INTO promocodes (id, hotel_id, code, pct_off, cents_off, valid_from, valid_to, max_redemptions) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, hotel_id AS "hotelId", code, pct_off AS "pctOff", cents_off AS "centsOff", valid_from AS "validFrom", valid_to AS "validTo", max_redemptions AS "maxRedemptions", redemptions, active',
      [randomUUID(), request.params.hotelId, input.code.toUpperCase(), input.pctOff ?? null, input.centsOff ?? null, input.validFrom ?? null, input.validTo ?? null, input.maxRedemptions ?? null]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/promocodes', async (request) => {
    return cast(
      await db.query(
        'SELECT id, hotel_id AS "hotelId", code, pct_off AS "pctOff", cents_off AS "centsOff", valid_from AS "validFrom", valid_to AS "validTo", max_redemptions AS "maxRedemptions", redemptions, active FROM promocodes WHERE hotel_id = $1 ORDER BY created_at',
        [request.params.hotelId]
      )
    );
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/vouchers', async (request, reply) => {
    const input = z.object({ amountCents: z.coerce.number().int().min(1), code: z.string().min(4).max(40).optional() }).parse(request.body ?? {});
    const code = (input.code ?? `GV-${randomUUID().slice(0, 8).toUpperCase()}`).toUpperCase();
    const row = await db.queryOne(
      'INSERT INTO vouchers (id, hotel_id, code, amount_cents, balance_cents) VALUES ($1, $2, $3, $4, $4) RETURNING id, hotel_id AS "hotelId", code, amount_cents AS "amountCents", balance_cents AS "balanceCents", status',
      [randomUUID(), request.params.hotelId, code, input.amountCents]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { code: string } }>('/vouchers/:code', async (request) => {
    const row = await db.queryOne(
      'SELECT id, hotel_id AS "hotelId", code, amount_cents AS "amountCents", balance_cents AS "balanceCents", status FROM vouchers WHERE code = $1',
      [request.params.code.toUpperCase()]
    );
    if (!row) throw NotFoundError(`voucher ${request.params.code} not found`);
    return row;
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/vouchers/:code/redeem', async (request) => {
    const input = z.object({ amountCents: z.coerce.number().int().min(1) }).parse(request.body ?? {});
    const voucher = await db.queryOne<{ id: string; balance_cents: number; status: string }>('SELECT * FROM vouchers WHERE code = $1', [
      request.params.code.toUpperCase()
    ]);
    if (!voucher || voucher.status !== 'active') throw NotFoundError(`voucher ${request.params.code} not found`);
    if (voucher.balance_cents < input.amountCents) throw ValidationError('insufficient voucher balance');
    const row = await db.queryOne(
      'UPDATE vouchers SET balance_cents = balance_cents - $2, status = CASE WHEN balance_cents - $2 <= 0 THEN \'redeemed\' ELSE status END WHERE id = $1 RETURNING id, code, balance_cents AS "balanceCents", status',
      [voucher.id, input.amountCents]
    );
    return row;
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
