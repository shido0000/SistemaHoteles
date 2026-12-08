import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ConflictError, NotFoundError, ValidationError, nightsBetween, quoteStay } from '@sistema/shared';
import type { Db, QueryRow } from '../db';
import { recordEvent } from './reservations';
import { assertCorporateAccount } from './corporate';

function cast<T>(rows: QueryRow[]): T[] {
  return rows as unknown as T[];
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

async function serializeBlock(db: Db, block: QueryRow): Promise<QueryRow> {
  const roomed = await db.queryOne<{ count: string }>(
    "SELECT COUNT(*) AS count FROM reservations WHERE group_block_id = $1 AND status IN ('confirmed','checked_in','checked_out')",
    [block.id]
  );
  const fromDate = new Date(block.from_date as string).toISOString().slice(0, 10);
  const toDate = new Date(block.to_date as string).toISOString().slice(0, 10);
  const nights = nightsBetween(fromDate, toDate).length;
  const revenue = await db.queryOne<{ total: string }>(
    "SELECT COALESCE(SUM(total_cents), 0) AS total FROM reservations WHERE group_block_id = $1 AND status IN ('confirmed','checked_in','checked_out')",
    [block.id]
  );
  const roomedCount = Number(roomed?.count ?? 0);
  return {
    id: block.id,
    hotelId: block.hotel_id,
    name: block.name,
    roomTypeId: block.room_type_id,
    fromDate,
    toDate,
    roomsBlocked: Number(block.rooms_blocked),
    cutoffDate: block.cutoff_date ? new Date(block.cutoff_date as string).toISOString().slice(0, 10) : null,
    status: block.status,
    corporateAccountId: block.corporate_account_id ?? null,
    pickup: {
      roomsSold: roomedCount,
      roomsLeft: Math.max(Number(block.rooms_blocked) - roomedCount, 0),
      nights,
      revenueCents: Number(revenue?.total ?? 0)
    }
  };
}

async function findOrCreateGuest(db: Db, hotelId: string, email: string, firstName: string, lastName: string): Promise<QueryRow> {
  const existing = await db.queryOne('SELECT * FROM guests WHERE hotel_id = $1 AND email = $2', [hotelId, email]);
  if (existing) return existing;
  const row = await db.queryOne(
    'INSERT INTO guests (id, hotel_id, email, first_name, last_name) VALUES ($1, $2, $3, $4, $5) RETURNING *',
    [randomUUID(), hotelId, email, firstName, lastName]
  );
  if (!row) throw new Error('guest insert failed');
  return row;
}

export function registerGroupRoutes(app: FastifyInstance, db: Db): void {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/group-blocks', async (request, reply) => {
    const input = z
      .object({
        name: z.string().min(2).max(120),
        roomTypeId: z.string().uuid(),
        fromDate: isoDate,
        toDate: isoDate,
        roomsBlocked: z.coerce.number().int().min(1).max(500),
        cutoffDate: isoDate.optional(),
        corporateAccountId: z.string().uuid().optional()
      })
      .refine((v) => v.toDate > v.fromDate, { message: 'toDate must be after fromDate' })
      .parse(request.body ?? {});
    const roomType = await db.queryOne('SELECT id FROM room_types WHERE id = $1 AND hotel_id = $2', [
      input.roomTypeId,
      request.params.hotelId
    ]);
    if (!roomType) throw NotFoundError(`room type ${input.roomTypeId} not found`);
    if (input.corporateAccountId) await assertCorporateAccount(db, request.params.hotelId, input.corporateAccountId);
    const row = await db.queryOne(
      `INSERT INTO group_blocks (id, hotel_id, name, room_type_id, from_date, to_date, rooms_blocked, cutoff_date, corporate_account_id)
       VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, $8::date, $9) RETURNING *`,
      [randomUUID(), request.params.hotelId, input.name, input.roomTypeId, input.fromDate, input.toDate, input.roomsBlocked, input.cutoffDate ?? null, input.corporateAccountId ?? null]
    );
    reply.code(201);
    return serializeBlock(db, row as QueryRow);
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/group-blocks', async (request) => {
    const blocks = cast<QueryRow>(
      await db.query('SELECT * FROM group_blocks WHERE hotel_id = $1 ORDER BY created_at DESC', [request.params.hotelId])
    );
    return cast(await Promise.all(blocks.map((b) => serializeBlock(db, b))));
  });

  app.get<{ Params: { id: string } }>('/group-blocks/:id', async (request) => {
    const block = await db.queryOne('SELECT * FROM group_blocks WHERE id = $1', [request.params.id]);
    if (!block) throw NotFoundError(`group block ${request.params.id} not found`);
    const roomingList = cast<QueryRow>(
      await db.query(
        `SELECT r.code, r.status, r.check_in, r.check_out, r.total_cents, g.first_name, g.last_name, g.email
         FROM reservations r LEFT JOIN guests g ON g.id = r.guest_id
         WHERE r.group_block_id = $1 ORDER BY r.created_at`,
        [request.params.id]
      )
    );
    return { ...(await serializeBlock(db, block)), roomingList };
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/group-blocks/:id/rooming-list', async (request, reply) => {
    const input = z
      .object({
        guests: z
          .array(
            z.object({
              email: z.string().email(),
              firstName: z.string().min(1),
              lastName: z.string().min(1),
              checkIn: isoDate.optional(),
              checkOut: isoDate.optional()
            })
          )
          .min(1)
          .max(500)
      })
      .parse(request.body ?? {});
    const block = await db.queryOne<QueryRow>('SELECT * FROM group_blocks WHERE id = $1', [request.params.id]);
    if (!block) throw NotFoundError(`group block ${request.params.id} not found`);
    if (block.status !== 'open') throw ConflictError(`group block is ${String(block.status)}`);
    const roomType = await db.queryOne<QueryRow>('SELECT * FROM room_types WHERE id = $1', [block.room_type_id]);
    if (!roomType) throw NotFoundError(`room type ${String(block.room_type_id)} not found`);
    const ratePlan = await db.queryOne<QueryRow>(
      'SELECT * FROM rate_plans WHERE room_type_id = $1 ORDER BY base_price_cents ASC LIMIT 1',
      [block.room_type_id]
    );
    if (!ratePlan) throw NotFoundError(`no rate plan for room type ${String(block.room_type_id)}`);
    const roomed = await db.queryOne<{ count: string }>(
      "SELECT COUNT(*) AS count FROM reservations WHERE group_block_id = $1 AND status IN ('confirmed','checked_in','checked_out')",
      [block.id]
    );
    let roomedCount = Number(roomed?.count ?? 0);
    const blockFrom = new Date(block.from_date as string).toISOString().slice(0, 10);
    const blockTo = new Date(block.to_date as string).toISOString().slice(0, 10);
    const created: string[] = [];
    const errors: Array<{ guest: string; error: string }> = [];
    for (const guestInput of input.guests) {
      const checkIn = guestInput.checkIn ?? blockFrom;
      const checkOut = guestInput.checkOut ?? blockTo;
      if (roomedCount >= Number(block.rooms_blocked)) {
        errors.push({ guest: guestInput.email, error: 'block is full' });
        continue;
      }
      if (checkOut <= checkIn || checkIn < blockFrom || checkOut > blockTo) {
        errors.push({ guest: guestInput.email, error: 'stay outside block dates' });
        continue;
      }
      try {
        const guest = await findOrCreateGuest(db, String(block.hotel_id), guestInput.email, guestInput.firstName, guestInput.lastName);
        const quote = quoteStay(Number(ratePlan.base_price_cents), checkIn, checkOut, 'EUR');
        const reservation = await db.queryOne<QueryRow>(
          `INSERT INTO reservations (id, hotel_id, code, guest_id, room_type_id, rate_plan_id, channel, status, check_in, check_out, adults, children, total_cents, currency, group_block_id)
           VALUES ($1, $2, $3, $4, $5, $6, 'group', 'confirmed', $7::date, $8::date, 2, 0, $9, $10, $11) RETURNING *`,
          [
            randomUUID(),
            block.hotel_id,
            `RES-${randomUUID().slice(0, 8).toUpperCase()}`,
            guest.id,
            block.room_type_id,
            ratePlan.id,
            checkIn,
            checkOut,
            quote.subtotalCents,
            quote.currency,
            block.id
          ]
        );
        if (!reservation) throw new Error('reservation insert failed');
        await recordEvent(db, 'reservation.created', {
          reservationId: reservation.id,
          hotelId: block.hotel_id,
          code: String(reservation.code),
          guestId: String(guest.id),
          roomTypeId: String(block.room_type_id),
          checkIn,
          checkOut,
          channel: 'group'
        });
        created.push(String(reservation.code));
        roomedCount += 1;
      } catch (err) {
        errors.push({ guest: guestInput.email, error: (err as Error).message });
      }
    }
    reply.code(201);
    return { created, errors, roomsLeft: Math.max(Number(block.rooms_blocked) - roomedCount, 0) };
  });

  app.post<{ Params: { id: string } }>('/group-blocks/:id/release', async (request) => {
    const block = await db.queryOne<QueryRow>('SELECT * FROM group_blocks WHERE id = $1', [request.params.id]);
    if (!block) throw NotFoundError(`group block ${request.params.id} not found`);
    if (block.status !== 'open') throw ConflictError(`group block is ${String(block.status)}`);
    const row = await db.queryOne("UPDATE group_blocks SET status = 'released' WHERE id = $1 RETURNING *", [block.id]);
    return serializeBlock(db, row as QueryRow);
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/waitlist', async (request, reply) => {
    const input = z
      .object({
        guestEmail: z.string().email(),
        guestName: z.string().min(1).max(120),
        checkIn: isoDate,
        checkOut: isoDate,
        roomTypeId: z.string().uuid().optional()
      })
      .refine((v) => v.checkOut > v.checkIn, { message: 'checkOut must be after checkIn' })
      .parse(request.body ?? {});
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const row = await db.queryOne(
      `INSERT INTO waitlist (id, hotel_id, room_type_id, guest_email, guest_name, check_in, check_out)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7::date) RETURNING id, hotel_id AS "hotelId", room_type_id AS "roomTypeId",
       guest_email AS "guestEmail", guest_name AS "guestName", check_in AS "checkIn", check_out AS "checkOut", status`,
      [randomUUID(), request.params.hotelId, input.roomTypeId ?? null, input.guestEmail, input.guestName, input.checkIn, input.checkOut]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/waitlist', async (request) => {
    const query = z.object({ status: z.enum(['waiting', 'converted', 'cancelled']).optional() }).parse(request.query ?? {});
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    return cast(
      await db.query(
        `SELECT id, hotel_id AS "hotelId", room_type_id AS "roomTypeId", guest_email AS "guestEmail", guest_name AS "guestName",
         check_in AS "checkIn", check_out AS "checkOut", status, converted_code AS "convertedCode", created_at AS "createdAt"
         FROM waitlist WHERE hotel_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY created_at`,
        [request.params.hotelId, query.status ?? null]
      )
    );
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/waitlist/:id/convert', async (request, reply) => {
    const input = z
      .object({ roomTypeId: z.string().uuid().optional(), adults: z.coerce.number().int().min(1).default(2) })
      .parse(request.body ?? {});
    const entry = await db.queryOne<QueryRow>('SELECT * FROM waitlist WHERE id = $1', [request.params.id]);
    if (!entry) throw NotFoundError(`waitlist entry ${request.params.id} not found`);
    if (entry.status !== 'waiting') throw ConflictError(`waitlist entry is ${String(entry.status)}`);
    const roomTypeId = input.roomTypeId ?? entry.room_type_id;
    if (!roomTypeId) throw ValidationError('roomTypeId required (entry has no room type)');
    const roomType = await db.queryOne<QueryRow>('SELECT * FROM room_types WHERE id = $1', [roomTypeId]);
    if (!roomType) throw NotFoundError(`room type ${String(roomTypeId)} not found`);
    const ratePlan = await db.queryOne<QueryRow>(
      'SELECT * FROM rate_plans WHERE room_type_id = $1 ORDER BY base_price_cents ASC LIMIT 1',
      [roomTypeId]
    );
    if (!ratePlan) throw NotFoundError(`no rate plan for room type ${String(roomTypeId)}`);
    const checkIn = new Date(entry.check_in as string).toISOString().slice(0, 10);
    const checkOut = new Date(entry.check_out as string).toISOString().slice(0, 10);
    const available = await db.queryOne<{ ok: boolean }>(
      `SELECT (
         (SELECT total_rooms FROM room_types WHERE id = $2)
         - COUNT(*)
       ) >= 1 AS ok
       FROM reservations
       WHERE hotel_id = $1 AND room_type_id = $2 AND status IN ('confirmed','checked_in','checked_out')
       AND check_in < $4::date AND check_out > $3::date`,
      [entry.hotel_id, roomTypeId, checkIn, checkOut]
    );
    if (!available?.ok) throw ConflictError('still no availability for those dates');
    const guest = await findOrCreateGuest(db, String(entry.hotel_id), String(entry.guest_email), String(entry.guest_name).split(' ')[0] ?? 'Guest', String(entry.guest_name).split(' ').slice(1).join(' ') || '-');
    const quote = quoteStay(Number(ratePlan.base_price_cents), checkIn, checkOut, 'EUR');
    const reservation = await db.queryOne<QueryRow>(
      `INSERT INTO reservations (id, hotel_id, code, guest_id, room_type_id, rate_plan_id, channel, status, check_in, check_out, adults, children, total_cents, currency)
       VALUES ($1, $2, $3, $4, $5, $6, 'direct', 'confirmed', $7::date, $8::date, $9, 0, $10, $11) RETURNING *`,
      [
        randomUUID(),
        entry.hotel_id,
        `RES-${randomUUID().slice(0, 8).toUpperCase()}`,
        guest.id,
        roomTypeId,
        ratePlan.id,
        checkIn,
        checkOut,
        input.adults,
        quote.subtotalCents,
        quote.currency
      ]
    );
    if (!reservation) throw new Error('reservation insert failed');
    await recordEvent(db, 'reservation.created', {
      reservationId: reservation.id,
      hotelId: entry.hotel_id,
      code: String(reservation.code),
      guestId: String(guest.id),
      roomTypeId: String(roomTypeId),
      checkIn,
      checkOut,
      channel: 'direct',
      fromWaitlist: entry.id
    });
    await db.query("UPDATE waitlist SET status = 'converted', converted_code = $2 WHERE id = $1", [entry.id, String(reservation.code)]);
    reply.code(201);
    return { reservationCode: String(reservation.code), totalCents: quote.subtotalCents, currency: quote.currency };
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/waitlist/matches', async (request) => {
    const rows = await db.query(
      `SELECT w.*, rt.code AS room_type_code, rt.total_rooms
       FROM waitlist w LEFT JOIN room_types rt ON rt.id = w.room_type_id
       WHERE w.hotel_id = $1 AND w.status = 'waiting'
       ORDER BY w.created_at`,
      [request.params.hotelId]
    );
    const entries = cast<QueryRow>(rows);
    const matches = [];
    for (const entry of entries) {
      const checkIn = new Date(entry.check_in as string).toISOString().slice(0, 10);
      const checkOut = new Date(entry.check_out as string).toISOString().slice(0, 10);
      const roomTypeId = entry.room_type_id ? String(entry.room_type_id) : null;
      let capacity: number;
      let sold: number;
      if (roomTypeId) {
        capacity = Number(entry.total_rooms ?? 0);
        const soldRow = await db.queryOne<{ count: string }>(
          `SELECT COUNT(*) AS count FROM reservations
           WHERE hotel_id = $1 AND room_type_id = $2 AND status IN ('confirmed','checked_in','checked_out')
           AND check_in < $4::date AND check_out > $3::date`,
          [entry.hotel_id, roomTypeId, checkIn, checkOut]
        );
        sold = Number(soldRow?.count ?? 0);
      } else {
        const capRow = await db.queryOne<{ total: string }>(
          'SELECT COALESCE(SUM(total_rooms), 0) AS total FROM room_types WHERE hotel_id = $1',
          [entry.hotel_id]
        );
        capacity = Number(capRow?.total ?? 0);
        const soldRow = await db.queryOne<{ count: string }>(
          `SELECT COUNT(*) AS count FROM reservations
           WHERE hotel_id = $1 AND status IN ('confirmed','checked_in','checked_out')
           AND check_in < $3::date AND check_out > $2::date`,
          [entry.hotel_id, checkIn, checkOut]
        );
        sold = Number(soldRow?.count ?? 0);
      }
      matches.push({
        id: String(entry.id),
        guestEmail: String(entry.guest_email),
        guestName: String(entry.guest_name),
        checkIn,
        checkOut,
        roomTypeId,
        roomTypeCode: entry.room_type_code ? String(entry.room_type_code) : null,
        roomsAvailable: Math.max(0, capacity - sold),
        available: capacity - sold >= 1
      });
    }
    return { hotelId: request.params.hotelId, waiting: matches.length, matchable: matches.filter((m) => m.available).length, matches };
  });

  app.post<{ Params: { id: string } }>('/waitlist/:id/cancel', async (request) => {
    const entry = await db.queryOne<QueryRow>('SELECT * FROM waitlist WHERE id = $1', [request.params.id]);
    if (!entry) throw NotFoundError(`waitlist entry ${request.params.id} not found`);
    if (entry.status !== 'waiting') throw ConflictError(`waitlist entry is ${String(entry.status)}`);
    const row = await db.queryOne("UPDATE waitlist SET status = 'cancelled' WHERE id = $1 RETURNING id, status", [entry.id]);
    return row;
  });
}
