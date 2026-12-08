import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ConflictError, NotFoundError, ValidationError } from '@sistema/shared';
import type { Db, QueryRow } from '../db';
import { recordEvent } from './reservations';

function cast<T>(rows: QueryRow[]): T[] {
  return rows as unknown as T[];
}

function isoDay(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export function registerFrontOfficeRoutes(app: FastifyInstance, db: Db): void {
  // --- Room move during a stay
  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/room-move', async (request) => {
    const input = z.object({ toRoomId: z.string().uuid() }).parse(request.body ?? {});
    const reservation = await db.queryOne('SELECT * FROM reservations WHERE code = $1', [request.params.code]);
    if (!reservation) throw NotFoundError(`reservation ${request.params.code} not found`);
    if (reservation.status !== 'checked_in') {
      throw ConflictError(`reservation ${request.params.code} is ${String(reservation.status)}, not checked_in`);
    }
    if (reservation.room_id === input.toRoomId) throw ValidationError('reservation is already in that room');
    const room = await db.queryOne('SELECT * FROM rooms WHERE id = $1', [input.toRoomId]);
    if (!room) throw NotFoundError(`room ${input.toRoomId} not found`);
    if (room.hotel_id !== reservation.hotel_id) throw ValidationError('room belongs to another hotel');
    if (room.room_type_id !== reservation.room_type_id) throw ValidationError('room type mismatch');
    if (room.status === 'out_of_service') throw ValidationError('room is out of service');
    const overlap = await db.queryOne(
      `SELECT code FROM reservations
       WHERE room_id = $1 AND id <> $2 AND status IN ('confirmed','checked_in')
       AND check_in < $4::date AND check_out > $3::date`,
      [input.toRoomId, reservation.id, reservation.check_in, reservation.check_out]
    );
    if (overlap) throw ConflictError(`room already occupied by ${String((overlap as { code: string }).code)}`);
    const fromRoomId = reservation.room_id;
    const row = await db.queryOne('UPDATE reservations SET room_id = $2 WHERE id = $1 RETURNING *', [
      reservation.id,
      input.toRoomId
    ]);
    if (fromRoomId) {
      await db.query("UPDATE rooms SET status = 'dirty' WHERE id = $1", [fromRoomId]);
    }
    await db.query("UPDATE rooms SET status = 'occupied' WHERE id = $1", [input.toRoomId]);
    await recordEvent(db, 'reservation.room_moved', {
      reservationId: reservation.id,
      code: reservation.code,
      hotelId: reservation.hotel_id,
      fromRoomId: fromRoomId ?? null,
      toRoomId: input.toRoomId
    });
    return {
      code: reservation.code,
      fromRoomId: fromRoomId ?? null,
      toRoomId: input.toRoomId
    };
  });

  // --- Guest requests with SLA
  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/requests', async (request, reply) => {
    const input = z
      .object({
        type: z.enum(['wake_up', 'amenity', 'cleaning', 'maintenance', 'transport', 'other']),
        note: z.string().max(500).optional(),
        slaMinutes: z.coerce.number().int().min(5).max(1440).default(60)
      })
      .parse(request.body ?? {});
    const reservation = await db.queryOne('SELECT * FROM reservations WHERE code = $1', [request.params.code]);
    if (!reservation) throw NotFoundError(`reservation ${request.params.code} not found`);
    const id = randomUUID();
    await db.query(
      `INSERT INTO guest_requests (id, hotel_id, reservation_id, type, note, sla_minutes, due_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $6))`,
      [id, reservation.hotel_id, reservation.id, input.type, input.note ?? null, input.slaMinutes]
    );
    await recordEvent(db, 'guest_request.created', {
      requestId: id,
      hotelId: reservation.hotel_id,
      reservationCode: reservation.code,
      type: input.type,
      slaMinutes: input.slaMinutes
    });
    reply.code(201);
    return { id, type: input.type, slaMinutes: input.slaMinutes, status: 'open' };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/requests', async (request) => {
    const query = z
      .object({ status: z.enum(['open', 'done', 'cancelled']).optional() })
      .parse(request.query ?? {});
    const rows = await db.query(
      `SELECT r.*, res.code AS reservation_code, res.room_id
       FROM guest_requests r JOIN reservations res ON res.id = r.reservation_id
       WHERE r.hotel_id = $1 AND ($2::text IS NULL OR r.status = $2)
       ORDER BY r.created_at DESC`,
      [request.params.hotelId, query.status ?? null]
    );
    return cast<QueryRow>(rows).map((r) => ({
      id: r.id,
      reservationCode: r.reservation_code,
      type: r.type,
      note: r.note,
      slaMinutes: Number(r.sla_minutes),
      status: r.status,
      dueAt: r.due_at,
      doneAt: r.done_at,
      createdAt: r.created_at
    }));
  });

  app.post<{ Params: { id: string } }>('/requests/:id/complete', async (request) => {
    const req = await db.queryOne('SELECT * FROM guest_requests WHERE id = $1', [request.params.id]);
    if (!req) throw NotFoundError(`request ${request.params.id} not found`);
    if (req.status !== 'open') throw ConflictError(`request is ${String(req.status)}`);
    await db.query("UPDATE guest_requests SET status = 'done', done_at = now() WHERE id = $1", [req.id]);
    await recordEvent(db, 'guest_request.completed', { requestId: req.id, hotelId: req.hotel_id });
    return { id: req.id, status: 'done' };
  });

  // --- Lost & found
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/lost-and-found', async (request, reply) => {
    const input = z
      .object({
        item: z.string().min(1).max(120),
        foundLocation: z.string().max(120).optional(),
        foundDate: isoDate,
        roomNumber: z.string().max(16).optional(),
        guestEmail: z.string().email().optional(),
        retentionDays: z.coerce.number().int().min(30).max(1095).default(180),
        notes: z.string().max(500).optional()
      })
      .parse(request.body ?? {});
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const retention = new Date(`${input.foundDate}T00:00:00Z`);
    retention.setUTCDate(retention.getUTCDate() + input.retentionDays);
    const id = randomUUID();
    await db.query(
      `INSERT INTO lost_and_found (id, hotel_id, item, found_location, found_date, room_number, guest_email, retention_until, notes)
       VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8::date, $9)`,
      [id, request.params.hotelId, input.item, input.foundLocation ?? null, input.foundDate, input.roomNumber ?? null, input.guestEmail ?? null, retention.toISOString().slice(0, 10), input.notes ?? null]
    );
    reply.code(201);
    return { id, status: 'stored', retentionUntil: retention.toISOString().slice(0, 10) };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/lost-and-found', async (request) => {
    const query = z
      .object({ status: z.enum(['stored', 'returned', 'disposed']).optional() })
      .parse(request.query ?? {});
    const rows = await db.query(
      'SELECT * FROM lost_and_found WHERE hotel_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY found_date DESC',
      [request.params.hotelId, query.status ?? null]
    );
    return cast<QueryRow>(rows).map((r) => ({
      id: r.id,
      item: r.item,
      foundLocation: r.found_location,
      foundDate: isoDay(r.found_date),
      roomNumber: r.room_number,
      guestEmail: r.guest_email,
      status: r.status,
      retentionUntil: r.retention_until ? isoDay(r.retention_until) : null,
      returnedTo: r.returned_to,
      returnedAt: r.returned_at,
      notes: r.notes
    }));
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/lost-and-found/:id/return', async (request) => {
    const input = z.object({ returnedTo: z.string().min(1).max(120) }).parse(request.body ?? {});
    const item = await db.queryOne('SELECT * FROM lost_and_found WHERE id = $1', [request.params.id]);
    if (!item) throw NotFoundError(`lost and found item ${request.params.id} not found`);
    if (item.status !== 'stored') throw ConflictError(`item is ${String(item.status)}`);
    await db.query("UPDATE lost_and_found SET status = 'returned', returned_to = $2, returned_at = now() WHERE id = $1", [
      item.id,
      input.returnedTo
    ]);
    await recordEvent(db, 'lost_and_found.returned', { itemId: item.id, hotelId: item.hotel_id, returnedTo: input.returnedTo });
    return { id: item.id, status: 'returned' };
  });

  // --- Cash close (Z report)
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/cash-close', async (request, reply) => {
    const input = z
      .object({
        closeDate: isoDate.optional(),
        countedCashCents: z.coerce.number().int().min(0).optional(),
        closedBy: z.string().max(80).optional()
      })
      .parse(request.body ?? {});
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const closeDate = input.closeDate ?? new Date().toISOString().slice(0, 10);
    const existing = await db.queryOne('SELECT id FROM cash_closes WHERE hotel_id = $1 AND close_date = $2::date', [
      request.params.hotelId,
      closeDate
    ]);
    if (existing) throw ConflictError(`cash close already exists for ${closeDate}`);
    const folioTotals = await db.query(
      `SELECT p.method, SUM(p.amount_cents) AS total
       FROM reservation_payments p
       WHERE p.status = 'received' AND p.created_at::date = $2::date
         AND EXISTS (SELECT 1 FROM reservations r WHERE r.id = p.reservation_id AND r.hotel_id = $1)
       GROUP BY p.method`,
      [request.params.hotelId, closeDate]
    );
    const masterTotals = await db.query(
      `SELECT COALESCE(f.method, 'transfer') AS method, SUM(f.amount_cents) AS total
       FROM master_folio_charges f
       JOIN group_blocks b ON b.id = f.block_id
       WHERE b.hotel_id = $1 AND f.kind = 'payment' AND f.posted_at::date = $2::date
       GROUP BY COALESCE(f.method, 'transfer')`,
      [request.params.hotelId, closeDate]
    );
    const totals: Record<string, number> = {};
    for (const row of cast<{ method: string; total: string }>(folioTotals)) {
      totals[row.method] = (totals[row.method] ?? 0) + Number(row.total);
    }
    for (const row of cast<{ method: string; total: string }>(masterTotals)) {
      totals[row.method] = (totals[row.method] ?? 0) + Number(row.total);
    }
    const cash = totals.cash ?? 0;
    const variance = input.countedCashCents === undefined ? null : input.countedCashCents - cash;
    const zRow = await db.queryOne<{ next: string }>(
      'SELECT COALESCE(MAX(z_number), 0) + 1 AS next FROM cash_closes WHERE hotel_id = $1',
      [request.params.hotelId]
    );
    const id = randomUUID();
    await db.query(
      `INSERT INTO cash_closes (id, hotel_id, z_number, close_date, totals, counted_cash_cents, variance_cents, closed_by)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8)`,
      [id, request.params.hotelId, Number(zRow?.next ?? 1), closeDate, JSON.stringify(totals), input.countedCashCents ?? null, variance, input.closedBy ?? null]
    );
    await recordEvent(db, 'cash_close.completed', {
      hotelId: request.params.hotelId,
      zNumber: Number(zRow?.next ?? 1),
      closeDate,
      totals,
      varianceCents: variance
    });
    reply.code(201);
    return { id, zNumber: Number(zRow?.next ?? 1), closeDate, totals, countedCashCents: input.countedCashCents ?? null, varianceCents: variance };
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/cash-closes', async (request) => {
    const rows = await db.query(
      'SELECT * FROM cash_closes WHERE hotel_id = $1 ORDER BY close_date DESC, z_number DESC',
      [request.params.hotelId]
    );
    return cast<QueryRow>(rows).map((r) => ({
      id: r.id,
      zNumber: Number(r.z_number),
      closeDate: isoDay(r.close_date),
      totals: r.totals,
      countedCashCents: r.counted_cash_cents === null ? null : Number(r.counted_cash_cents),
      varianceCents: r.variance_cents === null ? null : Number(r.variance_cents),
      closedBy: r.closed_by,
      createdAt: r.created_at
    }));
  });

  // --- Rate calendar (seasonal pricing)
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/rate-calendar', async (request, reply) => {
    const input = z
      .object({
        roomTypeId: z.string().uuid(),
        fromDate: isoDate,
        toDate: isoDate,
        priceCents: z.coerce.number().int().min(1),
        daysOfWeek: z.array(z.coerce.number().int().min(0).max(6)).max(7).optional()
      })
      .refine((v) => v.toDate >= v.fromDate, { message: 'toDate must be on or after fromDate' })
      .parse(request.body ?? {});
    const roomType = await db.queryOne('SELECT id FROM room_types WHERE id = $1 AND hotel_id = $2', [
      input.roomTypeId,
      request.params.hotelId
    ]);
    if (!roomType) throw NotFoundError(`room type ${input.roomTypeId} not found`);
    const days = new Set(input.daysOfWeek ?? []);
    const created: string[] = [];
    const cursor = new Date(`${input.fromDate}T00:00:00Z`);
    const end = new Date(`${input.toDate}T00:00:00Z`);
    while (cursor <= end) {
      const day = cursor.toISOString().slice(0, 10);
      if (days.size === 0 || days.has(cursor.getUTCDay())) {
        await db.query(
          `INSERT INTO rate_calendar (id, hotel_id, room_type_id, date, price_cents)
           VALUES ($1, $2, $3, $4::date, $5)
           ON CONFLICT (room_type_id, date) DO UPDATE SET price_cents = EXCLUDED.price_cents`,
          [randomUUID(), request.params.hotelId, input.roomTypeId, day, input.priceCents]
        );
        created.push(day);
      }
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    reply.code(201);
    return { created: created.length, fromDate: input.fromDate, toDate: input.toDate, priceCents: input.priceCents };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/rate-calendar', async (request) => {
    const query = z
      .object({
        roomTypeId: z.string().uuid().optional(),
        from: isoDate.optional(),
        to: isoDate.optional()
      })
      .parse(request.query ?? {});
    const rows = await db.query(
      `SELECT room_type_id AS "roomTypeId", date, price_cents AS "priceCents"
       FROM rate_calendar
       WHERE hotel_id = $1
         AND ($2::uuid IS NULL OR room_type_id = $2)
         AND ($3::date IS NULL OR date >= $3::date)
         AND ($4::date IS NULL OR date <= $4::date)
       ORDER BY date`,
      [request.params.hotelId, query.roomTypeId ?? null, query.from ?? null, query.to ?? null]
    );
    return cast<QueryRow>(rows).map((r) => ({ ...r, date: isoDay(r.date) }));
  });

  app.delete<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/rate-calendar', async (request) => {
    const query = z
      .object({ roomTypeId: z.string().uuid(), fromDate: isoDate, toDate: isoDate })
      .parse(request.query ?? {});
    const result = await db.query(
      'DELETE FROM rate_calendar WHERE hotel_id = $1 AND room_type_id = $2 AND date BETWEEN $3::date AND $4::date RETURNING id',
      [request.params.hotelId, query.roomTypeId, query.fromDate, query.toDate]
    );
    return { deleted: result.length };
  });
}
