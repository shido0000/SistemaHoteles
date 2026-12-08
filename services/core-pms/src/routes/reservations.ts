import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  nightsBetween,
  quoteStay,
  hasAvailability
} from '@sistema/shared';
import type { Db, QueryRow } from '../db';
import { assertCorporateAccount, corporateExposureCents } from './corporate';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

const reservationInput = z.object({
  guestId: z.string().uuid(),
  roomTypeId: z.string().uuid(),
  ratePlanId: z.string().uuid().optional(),
  checkIn: isoDate,
  checkOut: isoDate,
  adults: z.coerce.number().int().min(1).default(2),
  children: z.coerce.number().int().min(0).default(0),
  channel: z
    .enum(['direct', 'booking_com', 'expedia', 'airbnb', 'gds', 'corporate', 'walk_in', 'group'])
    .default('direct'),
  corporateAccountId: z.string().uuid().optional()
});

const chargeInput = z.object({
  description: z.string().min(1),
  amountCents: z.coerce.number().int()
});

const transferInput = z.object({
  targetHotelId: z.string().uuid(),
  roomTypeId: z.string().uuid().optional(),
  ratePlanId: z.string().uuid().optional(),
  reason: z.string().min(1).optional(),
  rgpdConsent: z.boolean(),
  rgpdBasis: z.enum(['consent', 'contract', 'legitimate_interest']).default('consent'),
  consentText: z.string().min(1).optional()
});

function cast<T>(rows: QueryRow[]): T[] {
  return rows as unknown as T[];
}

function isoDay(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export function serializeReservation(row: QueryRow) {
  return {
    id: row.id,
    hotelId: row.hotel_id,
    code: row.code,
    guestId: row.guest_id,
    roomTypeId: row.room_type_id,
    ratePlanId: row.rate_plan_id,
    channel: row.channel,
    status: row.status,
    checkIn: isoDay(row.check_in),
    checkOut: isoDay(row.check_out),
    adults: row.adults,
    children: row.children,
    totalCents: row.total_cents,
    currency: row.currency,
    roomId: row.room_id,
    corporateAccountId: row.corporate_account_id ?? null,
    groupBlockId: row.group_block_id ?? null,
    createdAt: row.created_at
  };
}

function reservationEventData(row: QueryRow) {
  return {
    reservationId: row.id as string,
    code: row.code as string,
    hotelId: row.hotel_id as string,
    guestId: row.guest_id as string,
    roomTypeId: row.room_type_id as string,
    channel: row.channel as string,
    status: row.status as string,
    checkIn: row.check_in as string,
    checkOut: row.check_out as string,
    totalCents: row.total_cents as number
  };
}

async function requireReservation(db: Db, code: string): Promise<QueryRow> {
  const reservation = await db.queryOne('SELECT * FROM reservations WHERE code = $1', [code]);
  if (!reservation) throw NotFoundError(`reservation ${code} not found`);
  return reservation;
}

async function assertAvailability(db: Db, hotelId: string, roomTypeId: string, checkIn: string, checkOut: string): Promise<void> {
  const roomType = await db.queryOne('SELECT * FROM room_types WHERE id = $1 AND hotel_id = $2', [roomTypeId, hotelId]);
  if (!roomType) throw NotFoundError(`room type ${roomTypeId} not found`);
  const hotel = await db.queryOne('SELECT overbooking_pct FROM hotels WHERE id = $1', [hotelId]);
  const buffer = Math.floor(((roomType.total_rooms as number) * Number(hotel?.overbooking_pct ?? 0)) / 100);
  const nights = nightsBetween(checkIn, checkOut);
  const overlapping = await db.query(
    `SELECT check_in::text AS "checkIn", check_out::text AS "checkOut", status
     FROM reservations
     WHERE hotel_id = $1 AND room_type_id = $2
       AND status IN ('pending', 'confirmed', 'checked_in')
       AND check_in < $4::date AND check_out > $3::date`,
    [hotelId, roomTypeId, checkIn, checkOut]
  );
  if (!hasAvailability(nights, (roomType.total_rooms as number) + buffer, cast(overlapping))) {
    throw ConflictError(`no availability for room type ${String(roomType.code)} between ${checkIn} and ${checkOut}`);
  }
}

export async function recordEvent(db: Db, type: string, payload: unknown): Promise<void> {
  await db.query('INSERT INTO events (type, payload) VALUES ($1, $2)', [type, JSON.stringify(payload)]);
}

export async function registerReservationRoutes(app: FastifyInstance, db: Db): Promise<void> {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/reservations', async (request, reply) => {
    const input = reservationInput.parse(request.body);
    if (input.checkOut <= input.checkIn) throw ValidationError('checkOut must be after checkIn');

    const roomType = await db.queryOne('SELECT * FROM room_types WHERE id = $1 AND hotel_id = $2', [input.roomTypeId, request.params.hotelId]);
    if (!roomType) throw NotFoundError(`room type ${input.roomTypeId} not found`);
    if (input.adults + input.children > (roomType.max_occupancy as number)) {
      throw ValidationError(`occupancy exceeds max ${String(roomType.max_occupancy)}`);
    }
    const guest = await db.queryOne('SELECT * FROM guests WHERE id = $1 AND hotel_id = $2', [input.guestId, request.params.hotelId]);
    if (!guest) throw NotFoundError(`guest ${input.guestId} not found`);

    const ratePlan = input.ratePlanId
      ? await db.queryOne('SELECT * FROM rate_plans WHERE id = $1 AND room_type_id = $2', [input.ratePlanId, input.roomTypeId])
      : await db.queryOne('SELECT * FROM rate_plans WHERE room_type_id = $1 ORDER BY base_price_cents ASC LIMIT 1', [input.roomTypeId]);
    if (!ratePlan) throw NotFoundError(`no rate plan found for room type ${input.roomTypeId}`);
    const nightsRequested = nightsBetween(input.checkIn, input.checkOut).length;
    if (nightsRequested < Number(ratePlan.min_stay ?? 1)) {
      throw ValidationError(`rate plan ${String(ratePlan.code)} requires a minimum stay of ${String(ratePlan.min_stay)} nights`);
    }
    if (ratePlan.closed_to_arrival) {
      throw ValidationError(`rate plan ${String(ratePlan.code)} is closed to arrival`);
    }

    await assertAvailability(db, request.params.hotelId, input.roomTypeId, input.checkIn, input.checkOut);
    const quote = quoteStay(ratePlan.base_price_cents as number, input.checkIn, input.checkOut, 'EUR');

    let totalCents = quote.subtotalCents;
    const calendarRows = await db.query(
      `SELECT date, price_cents FROM rate_calendar
       WHERE room_type_id = $1 AND date >= $2::date AND date < $3::date`,
      [input.roomTypeId, input.checkIn, input.checkOut]
    );
    if (calendarRows.length > 0) {
      const calendarPrices = new Map<string, number>(
        cast<{ date: unknown; price_cents: number }>(calendarRows).map((r) => [isoDay(r.date), Number(r.price_cents)])
      );
      const nights = nightsBetween(input.checkIn, input.checkOut);
      const nightlyTotal = nights.reduce((acc, night) => acc + (calendarPrices.get(night) ?? (ratePlan.base_price_cents as number)), 0);
      totalCents = nightlyTotal;
    }
    if (input.corporateAccountId) {
      const account = await assertCorporateAccount(db, request.params.hotelId, input.corporateAccountId);
      totalCents = Math.round((totalCents * (100 - Number(account.discount_pct))) / 100);
      if (account.credit_limit_cents !== null) {
        const exposure = await corporateExposureCents(db, input.corporateAccountId);
        if (exposure + totalCents > Number(account.credit_limit_cents)) {
          throw ConflictError(
            `corporate credit limit exceeded (exposure ${exposure} + ${totalCents} > limit ${String(account.credit_limit_cents)})`
          );
        }
      }
    }

    const row = await db.queryOne(
      `INSERT INTO reservations (id, hotel_id, code, guest_id, room_type_id, rate_plan_id, channel, status, check_in, check_out, adults, children, total_cents, currency, corporate_account_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'confirmed', $8::date, $9::date, $10, $11, $12, $13, $14) RETURNING *`,
      [
        randomUUID(),
        request.params.hotelId,
        `RES-${randomUUID().slice(0, 8).toUpperCase()}`,
        input.guestId,
        input.roomTypeId,
        ratePlan.id,
        input.channel,
        input.checkIn,
        input.checkOut,
        input.adults,
        input.children,
        totalCents,
        quote.currency,
        input.corporateAccountId ?? null
      ]
    );
    const reservation = row as QueryRow;
    await recordEvent(db, 'reservation.created', reservationEventData(reservation));
    reply.code(201);
    return serializeReservation(reservation);
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/reservations', async (request) => {
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const query = z
      .object({
        from: isoDate.optional(),
        to: isoDate.optional(),
        status: z.enum(['pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled']).optional()
      })
      .parse(request.query);
    const rows = await db.query(
      `SELECT * FROM reservations
       WHERE hotel_id = $1
         AND ($2::date IS NULL OR check_out > $2::date)
         AND ($3::date IS NULL OR check_in < $3::date)
         AND ($4::text IS NULL OR status = $4)
       ORDER BY check_in ASC, created_at ASC`,
      [request.params.hotelId, query.from ?? null, query.to ?? null, query.status ?? null]
    );
    return cast<QueryRow>(rows).map(serializeReservation);
  });

  app.get<{ Params: { id: string } }>('/reservations/by-id/:id', async (request) => {
    const reservation = await db.queryOne('SELECT * FROM reservations WHERE id = $1', [request.params.id]);
    if (!reservation) throw NotFoundError(`reservation ${request.params.id} not found`);
    return serializeReservation(reservation);
  });

  app.get<{ Params: { code: string } }>('/reservations/:code', async (request) => {
    const reservation = await requireReservation(db, request.params.code);
    const charges = await db.query('SELECT * FROM reservation_charges WHERE reservation_id = $1 ORDER BY posted_at', [reservation.id]);
    const paymentsRow = await db.queryOne<{ total: string }>(
      "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM reservation_payments WHERE reservation_id = $1 AND status = 'received'",
      [reservation.id]
    );
    return {
      ...serializeReservation(reservation),
      paymentsCents: Number(paymentsRow?.total ?? 0),
      charges: cast<{ id: string; description: string; amount_cents: number; posted_at: string }>(charges).map((c) => ({
        id: c.id,
        description: c.description,
        amountCents: c.amount_cents,
        postedAt: c.posted_at
      }))
    };
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/check-in', async (request) => {
    const reservation = await requireReservation(db, request.params.code);
    if (reservation.status !== 'confirmed') {
      throw ConflictError(`reservation ${request.params.code} is ${String(reservation.status)}, not confirmed`);
    }
    const body = (request.body ?? {}) as { roomId?: string };
    let roomId = body.roomId ?? null;
    if (roomId) {
      const room = await db.queryOne('SELECT * FROM rooms WHERE id = $1 AND hotel_id = $2', [roomId, reservation.hotel_id]);
      if (!room) throw NotFoundError(`room ${roomId} not found`);
      if (room.room_type_id !== reservation.room_type_id) throw ValidationError('room does not match reserved room type');
      if (room.status === 'out_of_service') throw ConflictError(`room ${String(room.number)} is out of service`);
    } else {
      const room = await db.queryOne(
        "SELECT * FROM rooms WHERE room_type_id = $1 AND status = 'clean' ORDER BY number LIMIT 1",
        [reservation.room_type_id]
      );
      if (!room) throw ConflictError('no clean room available for check-in');
      roomId = room.id as string;
    }
    const row = await db.queryOne(
      "UPDATE reservations SET status = 'checked_in', room_id = $1 WHERE id = $2 RETURNING *",
      [roomId, reservation.id]
    );
    await db.query("UPDATE rooms SET status = 'occupied' WHERE id = $1", [roomId]);
    await recordEvent(db, 'reservation.checked_in', { ...reservationEventData(row as QueryRow), roomId });
    return serializeReservation(row as QueryRow);
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/check-out', async (request) => {
    const reservation = await requireReservation(db, request.params.code);
    if (reservation.status !== 'checked_in') {
      throw ConflictError(`reservation ${request.params.code} is ${String(reservation.status)}, not checked_in`);
    }
    const body = (request.body ?? {}) as { routeToMaster?: boolean };
    if (body.routeToMaster && !reservation.group_block_id) {
      throw ValidationError('reservation has no group block; cannot route folio to a master account');
    }
    const row = await db.queryOne("UPDATE reservations SET status = 'checked_out' WHERE id = $1 RETURNING *", [reservation.id]);
    if (reservation.room_id) {
      await db.query("UPDATE rooms SET status = 'dirty' WHERE id = $1", [reservation.room_id]);
    }
    let routedCents = 0;
    if (body.routeToMaster && reservation.group_block_id) {
      const chargesRow = await db.queryOne<{ total: string }>(
        'SELECT COALESCE(SUM(amount_cents), 0) AS total FROM reservation_charges WHERE reservation_id = $1',
        [reservation.id]
      );
      const paymentsRow = await db.queryOne<{ total: string }>(
        "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM reservation_payments WHERE reservation_id = $1 AND status = 'received'",
        [reservation.id]
      );
      routedCents =
        Number(reservation.total_cents) + Number(chargesRow?.total ?? 0) - Number(paymentsRow?.total ?? 0);
      if (routedCents > 0) {
        await db.query(
          "INSERT INTO master_folio_charges (id, block_id, reservation_id, description, amount_cents, kind) VALUES ($1, $2, $3, $4, $5, 'charge')",
          [randomUUID(), reservation.group_block_id, reservation.id, `Folio ${String(reservation.code)}`, routedCents]
        );
        await db.query(
          "INSERT INTO reservation_payments (id, reservation_id, amount_cents, method, status) VALUES ($1, $2, $3, 'master_folio', 'routed')",
          [randomUUID(), reservation.id, routedCents]
        );
        await recordEvent(db, 'folio.routed_to_master', {
          reservationId: reservation.id,
          code: reservation.code,
          blockId: reservation.group_block_id,
          amountCents: routedCents
        });
      }
    }
    await recordEvent(db, 'reservation.checked_out', {
      ...reservationEventData(row as QueryRow),
      roomId: reservation.room_id
    });
    return { ...serializeReservation(row as QueryRow), routedToMasterCents: routedCents };
  });

  function cancellationTerms(policy: string, checkIn: string, totalCents: number): { daysToArrival: number; penaltyPct: number; penaltyCents: number } {
    const today = new Date().toISOString().slice(0, 10);
    const daysToArrival = Math.round((Date.parse(`${checkIn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
    let penaltyPct = 0;
    if (policy === 'strict') penaltyPct = 100;
    else if (policy === 'moderate') penaltyPct = daysToArrival < 3 ? 50 : 0;
    const penaltyCents = Math.round((totalCents * penaltyPct) / 100);
    return { daysToArrival, penaltyPct, penaltyCents };
  }

  async function performCancellation(reservation: QueryRow, reason: string | null): Promise<QueryRow> {
    const ratePlan = reservation.rate_plan_id
      ? await db.queryOne<QueryRow>('SELECT * FROM rate_plans WHERE id = $1', [reservation.rate_plan_id])
      : null;
    const policy = String(ratePlan?.cancellation_policy ?? 'flexible');
    const { penaltyPct, penaltyCents } = cancellationTerms(policy, isoDay(reservation.check_in), Number(reservation.total_cents));
    if (penaltyCents > 0) {
      await db.query('INSERT INTO reservation_charges (id, reservation_id, description, amount_cents) VALUES ($1, $2, $3, $4)', [
        randomUUID(),
        reservation.id,
        `Penalizacion de cancelacion (politica ${policy})`,
        penaltyCents
      ]);
    }
    const row = await db.queryOne("UPDATE reservations SET status = 'cancelled' WHERE id = $1 RETURNING *", [reservation.id]);
    await recordEvent(db, 'reservation.cancelled', {
      ...reservationEventData(row as QueryRow),
      policy,
      penaltyCents,
      reason
    });
    return row as QueryRow;
  }

  app.get<{ Params: { code: string } }>('/reservations/:code/cancellation-quote', async (request) => {
    const reservation = await requireReservation(db, request.params.code);
    if (!['confirmed', 'pending'].includes(String(reservation.status))) {
      throw ConflictError(`reservation ${request.params.code} is ${String(reservation.status)}, not cancellable`);
    }
    const ratePlan = reservation.rate_plan_id
      ? await db.queryOne<QueryRow>('SELECT * FROM rate_plans WHERE id = $1', [reservation.rate_plan_id])
      : null;
    const policy = String(ratePlan?.cancellation_policy ?? 'flexible');
    const { daysToArrival, penaltyPct, penaltyCents } = cancellationTerms(policy, isoDay(reservation.check_in), Number(reservation.total_cents));
    return {
      code: reservation.code,
      policy,
      daysToArrival,
      penaltyPct,
      penaltyCents,
      refundCents: Number(reservation.total_cents) - penaltyCents,
      cancellable: true
    };
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/cancel-self', async (request) => {
    const reservation = await requireReservation(db, request.params.code);
    if (!['confirmed', 'pending'].includes(String(reservation.status))) {
      throw ConflictError(`reservation ${request.params.code} is ${String(reservation.status)}, not cancellable`);
    }
    const input = z.object({ email: z.string().email() }).parse(request.body ?? {});
    const guest = await db.queryOne<{ email: string | null }>('SELECT email FROM guests WHERE id = $1', [reservation.guest_id]);
    if (!guest?.email || guest.email.toLowerCase() !== input.email.toLowerCase()) {
      throw ForbiddenError('email does not match the reservation guest');
    }
    const row = await performCancellation(reservation, 'self_service');
    return serializeReservation(row);
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/cancel', async (request) => {
    const reservation = await requireReservation(db, request.params.code);
    if (!['confirmed', 'pending'].includes(String(reservation.status))) {
      throw ConflictError(`reservation ${request.params.code} is ${String(reservation.status)}, not cancellable`);
    }
    const input = z.object({ reason: z.string().min(1).optional() }).parse(request.body ?? {});
    const ratePlan = reservation.rate_plan_id
      ? await db.queryOne<QueryRow>('SELECT * FROM rate_plans WHERE id = $1', [reservation.rate_plan_id])
      : null;
    const policy = String(ratePlan?.cancellation_policy ?? 'flexible');
    const { penaltyPct, penaltyCents } = cancellationTerms(policy, isoDay(reservation.check_in), Number(reservation.total_cents));
    const row = await performCancellation(reservation, input.reason ?? null);
    return { ...serializeReservation(row), policy, penaltyPct, penaltyCents };
  });

  app.post<{ Params: { code: string } }>('/reservations/:code/no-show', async (request) => {
    const reservation = await requireReservation(db, request.params.code);
    if (reservation.status !== 'confirmed') {
      throw ConflictError(`reservation ${request.params.code} is ${String(reservation.status)}, not confirmed`);
    }
    const row = await db.queryOne("UPDATE reservations SET status = 'no_show' WHERE id = $1 RETURNING *", [reservation.id]);
    await recordEvent(db, 'reservation.no_show', reservationEventData(row as QueryRow));
    return serializeReservation(row as QueryRow);
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/no-show-stats', async (request) => {
    const row = await db.queryOne<{ total: string; no_shows: string; cancelled: string }>(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE status = 'no_show') AS no_shows,
              COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled
       FROM reservations WHERE hotel_id = $1`,
      [request.params.hotelId]
    );
    const total = Number(row?.total ?? 0);
    const noShows = Number(row?.no_shows ?? 0);
    return {
      hotelId: request.params.hotelId,
      totalReservations: total,
      noShows,
      cancelled: Number(row?.cancelled ?? 0),
      noShowPct: total === 0 ? 0 : Math.round((noShows / total) * 10000) / 100
    };
  });

  app.patch<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/policy', async (request) => {
    const input = z.object({ overbookingPct: z.coerce.number().int().min(0).max(100) }).parse(request.body);
    const row = await db.queryOne('UPDATE hotels SET overbooking_pct = $1 WHERE id = $2 RETURNING id, name, overbooking_pct', [
      input.overbookingPct, request.params.hotelId
    ]);
    if (!row) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    return { id: row.id, name: row.name, overbookingPct: row.overbooking_pct };
  });

  app.patch<{ Params: { ratePlanId: string }; Body: unknown }>('/rate-plans/:ratePlanId/restrictions', async (request) => {
    const input = z
      .object({ minStay: z.coerce.number().int().min(1).max(30).optional(), closedToArrival: z.boolean().optional() })
      .parse(request.body);
    const plan = await db.queryOne('SELECT * FROM rate_plans WHERE id = $1', [request.params.ratePlanId]);
    if (!plan) throw NotFoundError(`rate plan ${request.params.ratePlanId} not found`);
    const row = await db.queryOne(
      'UPDATE rate_plans SET min_stay = $1, closed_to_arrival = $2 WHERE id = $3 RETURNING *',
      [input.minStay ?? plan.min_stay, input.closedToArrival ?? plan.closed_to_arrival, request.params.ratePlanId]
    );
    return row;
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/transfer', async (request, reply) => {
    const input = transferInput.parse(request.body);
    if (!input.rgpdConsent) {
      throw ValidationError(
        'transferring guest personal data between hotels requires explicit RGPD consent (rgpdConsent: true)'
      );
    }
    const reservation = await requireReservation(db, request.params.code);
    const checkIn = isoDay(reservation.check_in);
    const checkOut = isoDay(reservation.check_out);
    if (reservation.status !== 'pending' && reservation.status !== 'confirmed') {
      throw ConflictError(`cannot transfer a ${String(reservation.status)} reservation`);
    }
    if (reservation.hotel_id === input.targetHotelId) {
      throw ValidationError('target hotel must be different from the current hotel');
    }

    const targetHotel = await db.queryOne('SELECT * FROM hotels WHERE id = $1', [input.targetHotelId]);
    if (!targetHotel) throw NotFoundError(`hotel ${input.targetHotelId} not found`);

    let roomTypeId = input.roomTypeId ?? (reservation.room_type_id as string);
    let roomType = await db.queryOne('SELECT * FROM room_types WHERE id = $1 AND hotel_id = $2', [
      roomTypeId,
      input.targetHotelId
    ]);
    if (!roomType && !input.roomTypeId) {
      const sourceRoomType = await db.queryOne('SELECT code FROM room_types WHERE id = $1', [reservation.room_type_id]);
      if (sourceRoomType) {
        roomType = await db.queryOne('SELECT * FROM room_types WHERE hotel_id = $1 AND code = $2', [
          input.targetHotelId,
          sourceRoomType.code
        ]);
        if (roomType) roomTypeId = roomType.id as string;
      }
    }
    if (!roomType) {
      throw NotFoundError(`room type ${roomTypeId} does not belong to hotel ${input.targetHotelId}`);
    }
    if ((reservation.adults as number) + (reservation.children as number) > (roomType.max_occupancy as number)) {
      throw ValidationError(`occupancy exceeds max ${String(roomType.max_occupancy)}`);
    }

    const sourceGuest = await db.queryOne('SELECT * FROM guests WHERE id = $1', [reservation.guest_id]);
    if (!sourceGuest) throw NotFoundError(`guest ${String(reservation.guest_id)} not found`);

    const ratePlan = input.ratePlanId
      ? await db.queryOne('SELECT * FROM rate_plans WHERE id = $1 AND room_type_id = $2', [input.ratePlanId, roomTypeId])
      : await db.queryOne('SELECT * FROM rate_plans WHERE room_type_id = $1 ORDER BY base_price_cents ASC LIMIT 1', [roomTypeId]);
    if (!ratePlan) throw NotFoundError(`no rate plan found for room type ${roomTypeId} in hotel ${input.targetHotelId}`);
    const nightsRequested = nightsBetween(checkIn, checkOut).length;
    if (nightsRequested < Number(ratePlan.min_stay ?? 1)) {
      throw ValidationError(`rate plan ${String(ratePlan.code)} requires a minimum stay of ${String(ratePlan.min_stay)} nights`);
    }
    if (ratePlan.closed_to_arrival) {
      throw ValidationError(`rate plan ${String(ratePlan.code)} is closed to arrival`);
    }

    await assertAvailability(db, input.targetHotelId, roomTypeId, checkIn, checkOut);
    const quote = quoteStay(
      ratePlan.base_price_cents as number,
      checkIn,
      checkOut,
      String(targetHotel.currency ?? 'EUR')
    );

    const result = await db.transaction(async (tx) => {
      let targetGuestId: string | null = null;
      if (sourceGuest.email) {
        const existing = await tx.queryOne('SELECT id FROM guests WHERE hotel_id = $1 AND email = $2', [
          input.targetHotelId,
          sourceGuest.email
        ]);
        if (existing) targetGuestId = existing.id as string;
      }
      if (!targetGuestId) {
        const created = await tx.queryOne(
          'INSERT INTO guests (id, hotel_id, email, first_name, last_name, phone, language) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
          [
            randomUUID(),
            input.targetHotelId,
            sourceGuest.email ?? null,
            sourceGuest.first_name,
            sourceGuest.last_name,
            sourceGuest.phone ?? null,
            sourceGuest.language
          ]
        );
        targetGuestId = created!.id as string;
      }

      const newReservation = await tx.queryOne(
        `INSERT INTO reservations (id, hotel_id, code, guest_id, room_type_id, rate_plan_id, channel, status, check_in, check_out, adults, children, total_cents, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'confirmed', $8::date, $9::date, $10, $11, $12, $13) RETURNING *`,
        [
          randomUUID(),
          input.targetHotelId,
          `RES-${randomUUID().slice(0, 8).toUpperCase()}`,
          targetGuestId,
          roomTypeId,
          ratePlan.id,
          reservation.channel,
          checkIn,
          checkOut,
          reservation.adults,
          reservation.children,
          quote.subtotalCents,
          quote.currency
        ]
      );

      const movedCharges = await tx.query(
        'UPDATE reservation_charges SET reservation_id = $1 WHERE reservation_id = $2 RETURNING id',
        [newReservation!.id, reservation.id]
      );

      await tx.query("UPDATE reservations SET status = 'transferred' WHERE id = $1", [reservation.id]);

      await tx.query(
        `INSERT INTO reservation_transfers
           (id, reservation_id, new_reservation_id, from_hotel_id, to_hotel_id, from_guest_id, to_guest_id, reason, rgpd_basis, consent_text, requested_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          randomUUID(),
          reservation.id,
          newReservation!.id,
          reservation.hotel_id,
          input.targetHotelId,
          sourceGuest.id,
          targetGuestId,
          input.reason ?? null,
          input.rgpdBasis,
          input.consentText ?? null,
          request.headers['x-user-id'] ?? null
        ]
      );

      return { newReservation: newReservation as QueryRow, movedCharges: movedCharges.length, targetGuestId };
    });

    await recordEvent(db, 'reservation.transferred', {
      reservationId: reservation.id,
      code: reservation.code,
      hotelId: reservation.hotel_id,
      guestId: reservation.guest_id,
      toHotelId: input.targetHotelId,
      newReservationId: result.newReservation.id,
      newCode: result.newReservation.code,
      newGuestId: result.targetGuestId,
      reason: input.reason ?? null,
      rgpdBasis: input.rgpdBasis
    });

    reply.code(201);
    return {
      from: serializeReservation(await requireReservation(db, request.params.code)),
      to: serializeReservation(result.newReservation),
      movedCharges: result.movedCharges,
      rgpdBasis: input.rgpdBasis
    };
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/charges', async (request, reply) => {
    const reservation = await requireReservation(db, request.params.code);
    if (reservation.status === 'cancelled') throw ConflictError('cannot post charges to a cancelled reservation');
    const input = chargeInput.parse(request.body);
    const row = await db.queryOne(
      'INSERT INTO reservation_charges (id, reservation_id, description, amount_cents) VALUES ($1, $2, $3, $4) RETURNING *',
      [randomUUID(), reservation.id, input.description, input.amountCents]
    );
    await recordEvent(db, 'charge.posted', {
      reservationId: reservation.id,
      amountCents: input.amountCents,
      description: input.description
    });
    reply.code(201);
    return row;
  });
}
