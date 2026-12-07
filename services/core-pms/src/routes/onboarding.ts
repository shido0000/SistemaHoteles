import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  nightsBetween,
  quoteStay,
  hasAvailability
} from '@sistema/shared';
import type { Db, QueryRow } from '../db';
import { parseGuestsCsv, parseReservationsCsv } from './csv';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

function cast<T>(rows: QueryRow[]): T[] {
  return rows as unknown as T[];
}

function isoDay(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

async function recordEvent(db: Db, type: string, payload: unknown): Promise<void> {
  await db.query('INSERT INTO events (type, payload) VALUES ($1, $2)', [type, JSON.stringify(payload)]);
}

async function assertAvailability(
  db: Db,
  hotelId: string,
  roomTypeId: string,
  checkIn: string,
  checkOut: string
): Promise<void> {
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
  const capacity = (roomType.total_rooms as number) + buffer;
  if (!hasAvailability(nights, capacity, cast(overlapping))) {
    throw ConflictError(`no availability for room type ${String(roomType.code)} between ${checkIn} and ${checkOut}`);
  }
}

async function linkParty(db: Db, guestId: string, guest: QueryRow): Promise<void> {
  if (!guest.email) return;
  const party = await db.queryOne('SELECT id FROM parties WHERE email = $1', [guest.email]);
  let partyId: string;
  if (party) {
    partyId = party.id as string;
    await db.query(
      'UPDATE parties SET first_name = COALESCE(first_name, $1), last_name = COALESCE(last_name, $2), phone = COALESCE(phone, $3) WHERE id = $4',
      [guest.first_name, guest.last_name, guest.phone, partyId]
    );
  } else {
    const created = await db.queryOne(
      'INSERT INTO parties (id, email, first_name, last_name, phone, language) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [randomUUID(), guest.email, guest.first_name, guest.last_name, guest.phone, guest.language]
    );
    partyId = created!.id as string;
  }
  await db.query(
    'INSERT INTO guest_parties (guest_id, party_id) VALUES ($1, $2) ON CONFLICT (guest_id) DO NOTHING',
    [guestId, partyId]
  );
}

export async function registerOnboardingRoutes(app: FastifyInstance, db: Db): Promise<void> {
  app.post<{ Body: unknown }>('/onboarding', async (request, reply) => {
    const input = z
      .object({
        name: z.string().min(1),
        currency: z.string().length(3).default('EUR'),
        taxId: z.string().regex(/^[A-Z0-9]{9}$/, 'expected Spanish NIF/CIF').optional(),
        address: z.string().optional(),
        city: z.string().optional(),
        contactEmail: z.string().email().optional(),
        roomsPerFloor: z.coerce.number().int().min(1).max(40).default(10),
        roomTypes: z
          .array(
            z.object({
              code: z.string().min(1),
              name: z.string().min(1),
              maxOccupancy: z.coerce.number().int().min(1),
              totalRooms: z.coerce.number().int().min(1),
              basePriceCents: z.coerce.number().int().min(0)
            })
          )
          .min(1)
      })
      .parse(request.body);

    const hotelId = randomUUID();
    const createdTypes: Array<{ id: string; code: string; rooms: number; ratePlanId: string }> = [];
    let roomCursor = 0;

    const result = await db.transaction(async (tx) => {
      const hotel = await tx.queryOne(
        'INSERT INTO hotels (id, name, currency, tax_id, address, city, contact_email) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *',
        [hotelId, input.name, input.currency, input.taxId ?? null, input.address ?? null, input.city ?? null, input.contactEmail ?? null]
      );
      if (!hotel) throw new Error('hotel insert failed');
      for (const rt of input.roomTypes) {
        const roomType = await tx.queryOne(
          'INSERT INTO room_types (id, hotel_id, code, name, max_occupancy, total_rooms) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
          [randomUUID(), hotelId, rt.code, rt.name, rt.maxOccupancy, rt.totalRooms]
        );
        if (!roomType) throw new Error('room type insert failed');
        const ratePlan = await tx.queryOne(
          "INSERT INTO rate_plans (id, hotel_id, room_type_id, code, name, base_price_cents) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
          [randomUUID(), hotelId, roomType.id, `${rt.code}-BAR`, `Tarifa BAR ${rt.name}`, rt.basePriceCents]
        );
        if (!ratePlan) throw new Error('rate plan insert failed');
        for (let i = 0; i < rt.totalRooms; i += 1) {
          const floor = Math.floor(roomCursor / input.roomsPerFloor) + 1;
          const position = (roomCursor % input.roomsPerFloor) + 1;
          const number = `${floor}${String(position).padStart(2, '0')}`;
          roomCursor += 1;
          await tx.query(
            'INSERT INTO rooms (id, hotel_id, room_type_id, number, floor) VALUES ($1, $2, $3, $4, $5)',
            [randomUUID(), hotelId, roomType.id, number, floor]
          );
        }
        createdTypes.push({ id: roomType.id as string, code: rt.code, rooms: rt.totalRooms, ratePlanId: ratePlan.id as string });
      }
      return { hotel: hotel as QueryRow, roomTypes: createdTypes };
    });

    await recordEvent(db, 'hotel.onboarded', {
      hotelId,
      name: input.name,
      roomTypes: createdTypes.map((rt) => rt.code)
    });
    reply.code(201);
    return {
      hotel: {
        id: result.hotel.id,
        name: result.hotel.name,
        currency: result.hotel.currency,
        taxId: result.hotel.tax_id,
        city: result.hotel.city
      },
      roomTypes: result.roomTypes
    };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/import/guests', async (request, reply) => {
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const text = typeof request.body === 'string' ? request.body : '';
    if (!text.trim()) throw ValidationError('expected text/csv body');
    const { rows, errors } = parseGuestsCsv(text);
    let created = 0;
    let skipped = 0;
    for (const row of rows) {
      const existing = row.email
        ? await db.queryOne('SELECT id FROM guests WHERE hotel_id = $1 AND email = $2', [request.params.hotelId, row.email])
        : null;
      if (existing) {
        skipped += 1;
        continue;
      }
      const guest = await db.queryOne(
        'INSERT INTO guests (id, hotel_id, email, first_name, last_name, phone, language) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *',
        [randomUUID(), request.params.hotelId, row.email, row.firstName, row.lastName, row.phone, row.language]
      );
      if (guest) await linkParty(db, guest.id as string, guest);
      created += 1;
    }
    reply.code(201);
    return { created, skipped, errors };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/import/reservations', async (request, reply) => {
    const hotel = await db.queryOne('SELECT id, currency FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const text = typeof request.body === 'string' ? request.body : '';
    if (!text.trim()) throw ValidationError('expected text/csv body');
    const { rows, errors } = parseReservationsCsv(text);
    const roomTypes = cast<{ id: string; code: string; max_occupancy: number }>(
      await db.query('SELECT id, code, max_occupancy FROM room_types WHERE hotel_id = $1', [request.params.hotelId])
    );
    const byCode = new Map(roomTypes.map((rt) => [rt.code, rt]));
    let created = 0;
    for (const row of rows) {
      const roomType = byCode.get(row.roomTypeCode);
      if (!roomType) {
        errors.push(`room type ${row.roomTypeCode} not found in hotel`);
        continue;
      }
      if (row.adults + row.children > roomType.max_occupancy) {
        errors.push(`room type ${row.roomTypeCode} max occupancy ${roomType.max_occupancy} exceeded`);
        continue;
      }
      await assertAvailability(db, request.params.hotelId, roomType.id, row.checkIn, row.checkOut);
      let guest = await db.queryOne('SELECT * FROM guests WHERE hotel_id = $1 AND email = $2', [
        request.params.hotelId,
        row.guestEmail
      ]);
      if (!guest) {
        guest = await db.queryOne(
          'INSERT INTO guests (id, hotel_id, email, first_name, last_name, language) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
          [randomUUID(), request.params.hotelId, row.guestEmail, row.guestFirstName, row.guestLastName, 'es']
        );
      }
      if (!guest) {
        errors.push(`guest ${row.guestEmail} could not be created`);
        continue;
      }
      await linkParty(db, guest.id as string, guest);
      const ratePlan = await db.queryOne(
        'SELECT * FROM rate_plans WHERE room_type_id = $1 ORDER BY base_price_cents ASC LIMIT 1',
        [roomType.id]
      );
      if (!ratePlan) {
        errors.push(`no rate plan for room type ${row.roomTypeCode}`);
        continue;
      }
      const total = row.totalCents ?? quoteStay(ratePlan.base_price_cents as number, row.checkIn, row.checkOut, String(hotel.currency ?? 'EUR')).subtotalCents;
      await db.query(
        `INSERT INTO reservations (id, hotel_id, code, guest_id, room_type_id, rate_plan_id, channel, status, check_in, check_out, adults, children, total_cents, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'confirmed', $8::date, $9::date, $10, $11, $12, $13)`,
        [
          randomUUID(),
          request.params.hotelId,
          `RES-${randomUUID().slice(0, 8).toUpperCase()}`,
          guest.id,
          roomType.id,
          ratePlan.id,
          row.channel,
          row.checkIn,
          row.checkOut,
          row.adults,
          row.children,
          total,
          String(hotel.currency ?? 'EUR')
        ]
      );
      created += 1;
    }
    await recordEvent(db, 'import.completed', {
      hotelId: request.params.hotelId,
      created,
      errorCount: errors.length
    });
    reply.code(201);
    return { created, errors };
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/payments', async (request, reply) => {
    const input = z
      .object({
        amountCents: z.coerce.number().int().min(1),
        method: z.enum(['card', 'cash', 'transfer', 'ota_virtual_card']).default('card'),
        pspIntentId: z.string().optional()
      })
      .parse(request.body);
    const reservation = await db.queryOne('SELECT * FROM reservations WHERE code = $1', [request.params.code]);
    if (!reservation) throw NotFoundError(`reservation ${request.params.code} not found`);
    if (reservation.status === 'cancelled') throw ConflictError('cannot post payments to a cancelled reservation');
    const row = await db.queryOne(
      'INSERT INTO reservation_payments (id, reservation_id, amount_cents, method, psp_intent_id) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [randomUUID(), reservation.id, input.amountCents, input.method, input.pspIntentId ?? null]
    );
    await recordEvent(db, 'payment.received', {
      reservationId: reservation.id,
      code: reservation.code,
      hotelId: reservation.hotel_id,
      amountCents: input.amountCents,
      method: input.method
    });
    reply.code(201);
    return row;
  });

  app.get<{ Params: { code: string } }>('/reservations/:code/folio', async (request) => {
    const reservation = await db.queryOne('SELECT * FROM reservations WHERE code = $1', [request.params.code]);
    if (!reservation) throw NotFoundError(`reservation ${request.params.code} not found`);
    const charges = await db.query('SELECT * FROM reservation_charges WHERE reservation_id = $1 ORDER BY posted_at', [reservation.id]);
    const payments = await db.query('SELECT * FROM reservation_payments WHERE reservation_id = $1 ORDER BY created_at', [reservation.id]);
    const chargesTotal = cast<{ amount_cents: number }>(charges).reduce((acc, c) => acc + c.amount_cents, 0);
    const paymentsTotal = cast<{ amount_cents: number }>(payments).reduce((acc, p) => acc + p.amount_cents, 0);
    const balanceCents = (reservation.total_cents as number) + chargesTotal - paymentsTotal;
    return {
      reservationCode: reservation.code,
      status: reservation.status,
      currency: reservation.currency,
      roomTotalCents: reservation.total_cents,
      charges: cast<QueryRow>(charges).map((c) => ({
        id: c.id,
        description: c.description,
        amountCents: c.amount_cents,
        postedAt: c.posted_at
      })),
      chargesTotalCents: chargesTotal,
      payments: cast<QueryRow>(payments).map((p) => ({
        id: p.id,
        amountCents: p.amount_cents,
        method: p.method,
        pspIntentId: p.psp_intent_id,
        createdAt: p.created_at
      })),
      paymentsTotalCents: paymentsTotal,
      balanceCents
    };
  });

  app.get<{ Params: { id: string } }>('/parties/:id', async (request) => {
    const party = await db.queryOne('SELECT * FROM parties WHERE id = $1', [request.params.id]);
    if (!party) throw NotFoundError(`party ${request.params.id} not found`);
    const guestLinks = await db.query(
      `SELECT g.id, g.hotel_id AS "hotelId", h.name AS "hotelName", g.language
       FROM guest_parties gp JOIN guests g ON g.id = gp.guest_id JOIN hotels h ON h.id = g.hotel_id
       WHERE gp.party_id = $1`,
      [request.params.id]
    );
    const stayRows = await db.query(
      `SELECT r.hotel_id AS "hotelId", h.name AS "hotelName", r.code, r.status, r.check_in::text AS "checkIn",
              r.check_out::text AS "checkOut", r.total_cents AS "totalCents", r.currency
       FROM reservations r
       JOIN guests g ON g.id = r.guest_id
       JOIN hotels h ON h.id = r.hotel_id
       JOIN guest_parties gp ON gp.guest_id = g.id
       WHERE gp.party_id = $1
       ORDER BY r.check_in DESC LIMIT 200`,
      [request.params.id]
    );
    const stays = cast<QueryRow>(stayRows);
    const lifetimeRevenueCents = stays
      .filter((s) => s.status !== 'cancelled' && s.status !== 'transferred')
      .reduce((acc, s) => acc + Number(s.totalCents ?? 0), 0);
    return {
      id: party.id,
      email: party.email,
      firstName: party.first_name,
      lastName: party.last_name,
      phone: party.phone,
      language: party.language,
      guestProfiles: cast(guestLinks),
      stays,
      totalStays: stays.length,
      lifetimeRevenueCents
    };
  });

  app.get<{ Querystring: unknown }>('/parties', async (request) => {
    const query = z.object({ q: z.string().min(2) }).parse(request.query);
    const like = `%${query.q}%`;
    return cast(
      await db.query(
        `SELECT p.id, p.email, p.first_name AS "firstName", p.last_name AS "lastName",
                COUNT(gp.guest_id)::int AS linkedGuests
         FROM parties p LEFT JOIN guest_parties gp ON gp.party_id = p.id
         WHERE p.email ILIKE $1 OR p.first_name ILIKE $1 OR p.last_name ILIKE $1
         GROUP BY p.id ORDER BY p.last_name LIMIT 50`,
        [like]
      )
    );
  });
}

export { isoDay, assertAvailability, linkParty };
