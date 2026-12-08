import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ConflictError, NotFoundError, ValidationError } from '@sistema/shared';
import type { Db, QueryRow } from '../db';
import { linkParty } from './onboarding';

const currency = z.string().length(3).default('EUR');

const hotelInput = z.object({ name: z.string().min(1), currency });

const roomTypeInput = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  maxOccupancy: z.coerce.number().int().min(1),
  totalRooms: z.coerce.number().int().min(1)
});

const roomInput = z.object({
  roomTypeId: z.string().uuid(),
  number: z.string().min(1),
  floor: z.coerce.number().int().optional().nullable()
});

const ratePlanInput = z.object({
  roomTypeId: z.string().uuid(),
  code: z.string().min(1),
  name: z.string().min(1),
  basePriceCents: z.coerce.number().int().min(0),
  cancellationPolicy: z.enum(['flexible', 'moderate', 'strict']).default('flexible'),
  noShowFeePct: z.coerce.number().int().min(0).max(100).default(100)
});

const guestInput = z.object({
  email: z.string().email().optional().nullable(),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  phone: z.string().optional().nullable(),
  language: z.string().min(2).max(8).default('es')
});

function cast<T>(rows: QueryRow[]): T[] {
  return rows as unknown as T[];
}

async function requireHotel(db: Db, hotelId: string): Promise<QueryRow> {
  const hotel = await db.queryOne('SELECT * FROM hotels WHERE id = $1', [hotelId]);
  if (!hotel) throw NotFoundError(`hotel ${hotelId} not found`);
  return hotel;
}

export async function registerCatalogRoutes(app: FastifyInstance, db: Db): Promise<void> {
  app.get('/healthz', async () => ({ status: 'ok', service: 'core-pms' }));

  app.post<{ Body: unknown }>('/hotels', async (request, reply) => {
    const input = hotelInput.parse(request.body);
    const row = await db.queryOne(
      'INSERT INTO hotels (id, name, currency) VALUES ($1, $2, $3) RETURNING *',
      [randomUUID(), input.name, input.currency]
    );
    reply.code(201);
    return cast(row ? [row] : [])[0];
  });

  app.get('/hotels', async () => cast(await db.query('SELECT * FROM hotels ORDER BY created_at')));

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId', async (request) => {
    return requireHotel(db, request.params.hotelId);
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/room-types', async (request, reply) => {
    await requireHotel(db, request.params.hotelId);
    const input = roomTypeInput.parse(request.body);
    const row = await db.queryOne(
      'INSERT INTO room_types (id, hotel_id, code, name, max_occupancy, total_rooms) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [randomUUID(), request.params.hotelId, input.code, input.name, input.maxOccupancy, input.totalRooms]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/room-types', async (request) => {
    await requireHotel(db, request.params.hotelId);
    return cast(await db.query('SELECT * FROM room_types WHERE hotel_id = $1 ORDER BY code', [request.params.hotelId]));
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/rooms', async (request, reply) => {
    await requireHotel(db, request.params.hotelId);
    const input = roomInput.parse(request.body);
    const roomType = await db.queryOne('SELECT * FROM room_types WHERE id = $1 AND hotel_id = $2', [input.roomTypeId, request.params.hotelId]);
    if (!roomType) throw NotFoundError(`room type ${input.roomTypeId} not found`);
    const duplicate = await db.queryOne('SELECT id FROM rooms WHERE hotel_id = $1 AND number = $2', [request.params.hotelId, input.number]);
    if (duplicate) throw ConflictError(`room number ${input.number} already exists`);
    const row = await db.queryOne(
      'INSERT INTO rooms (id, hotel_id, room_type_id, number, floor) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [randomUUID(), request.params.hotelId, input.roomTypeId, input.number, input.floor ?? null]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/rooms', async (request) => {
    await requireHotel(db, request.params.hotelId);
    return cast(await db.query('SELECT * FROM rooms WHERE hotel_id = $1 ORDER BY number', [request.params.hotelId]));
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/rate-plans', async (request, reply) => {
    await requireHotel(db, request.params.hotelId);
    const input = ratePlanInput.parse(request.body);
    const roomType = await db.queryOne('SELECT * FROM room_types WHERE id = $1 AND hotel_id = $2', [input.roomTypeId, request.params.hotelId]);
    if (!roomType) throw NotFoundError(`room type ${input.roomTypeId} not found`);
    const row = await db.queryOne(
      'INSERT INTO rate_plans (id, hotel_id, room_type_id, code, name, base_price_cents, cancellation_policy, no_show_fee_pct) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *',
      [randomUUID(), request.params.hotelId, input.roomTypeId, input.code, input.name, input.basePriceCents, input.cancellationPolicy, input.noShowFeePct]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/rate-plans', async (request) => {
    await requireHotel(db, request.params.hotelId);
    return cast(await db.query('SELECT * FROM rate_plans WHERE hotel_id = $1 ORDER BY code', [request.params.hotelId]));
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/guests', async (request, reply) => {
    await requireHotel(db, request.params.hotelId);
    const input = guestInput.parse(request.body);
    const guest = await db.queryOne(
      'INSERT INTO guests (id, hotel_id, email, first_name, last_name, phone, language) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *',
      [randomUUID(), request.params.hotelId, input.email ?? null, input.firstName, input.lastName, input.phone ?? null, input.language]
    );
    if (guest) await linkParty(db, guest.id as string, guest);
    reply.code(201);
    return guest;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/guests', async (request) => {
    await requireHotel(db, request.params.hotelId);
    return cast(await db.query('SELECT * FROM guests WHERE hotel_id = $1 ORDER BY last_name', [request.params.hotelId]));
  });

  app.get<{ Querystring: unknown }>('/guests/search', async (request) => {
    const input = z.object({ q: z.string().min(2) }).parse(request.query);
    const like = `%${input.q}%`;
    const rows = await db.query(
      `SELECT g.id, g.hotel_id AS "hotelId", h.name AS "hotelName", g.email, g.first_name AS "firstName",
              g.last_name AS "lastName", g.phone, g.created_at AS "createdAt"
       FROM guests g JOIN hotels h ON h.id = g.hotel_id
       WHERE g.email ILIKE $1 OR g.first_name ILIKE $1 OR g.last_name ILIKE $1 OR g.phone ILIKE $1
       ORDER BY g.last_name, g.first_name
       LIMIT 50`,
      [like]
    );
    return cast(rows);
  });

  app.get<{ Params: { guestId: string } }>('/guests/:guestId', async (request) => {
    const guest = await db.queryOne('SELECT * FROM guests WHERE id = $1', [request.params.guestId]);
    if (!guest) throw NotFoundError(`guest ${request.params.guestId} not found`);
    return guest;
  });

  app.get('/events', async (request) => {
    const query = request.query as { limit?: string; after?: string };
    const limit = Math.min(Number(query.limit ?? 50) || 50, 200);
    if (query.after) {
      const after = Number(query.after) || 0;
      return cast(
        await db.query('SELECT id, type, payload, occurred_at FROM events WHERE id > $1 ORDER BY id ASC LIMIT $2', [after, limit])
      );
    }
    return cast(await db.query('SELECT id, type, payload, occurred_at FROM events ORDER BY id DESC LIMIT $1', [limit]));
  });

  app.patch<{ Params: { roomId: string }; Body: unknown }>('/rooms/:roomId/status', async (request) => {
    const input = z.object({ status: z.enum(['clean', 'dirty', 'occupied', 'out_of_service']) }).parse(request.body);
    const room = await db.queryOne('SELECT * FROM rooms WHERE id = $1', [request.params.roomId]);
    if (!room) throw NotFoundError(`room ${request.params.roomId} not found`);
    const row = await db.queryOne('UPDATE rooms SET status = $1 WHERE id = $2 RETURNING *', [input.status, request.params.roomId]);
    return row;
  });

  app.patch<{ Params: { ratePlanId: string }; Body: unknown }>('/rate-plans/:ratePlanId', async (request) => {
    const input = z
      .object({
        basePriceCents: z.coerce.number().int().min(0).optional(),
        name: z.string().min(1).optional(),
        cancellationPolicy: z.enum(['flexible', 'moderate', 'strict']).optional(),
        noShowFeePct: z.coerce.number().int().min(0).max(100).optional()
      })
      .parse(request.body);
    if (input.basePriceCents === undefined && input.name === undefined && input.cancellationPolicy === undefined && input.noShowFeePct === undefined) {
      throw ValidationError('nothing to update');
    }
    const plan = await db.queryOne('SELECT * FROM rate_plans WHERE id = $1', [request.params.ratePlanId]);
    if (!plan) throw NotFoundError(`rate plan ${request.params.ratePlanId} not found`);
    const row = await db.queryOne(
      'UPDATE rate_plans SET base_price_cents = COALESCE($1, base_price_cents), name = COALESCE($2, name), cancellation_policy = COALESCE($3, cancellation_policy), no_show_fee_pct = COALESCE($4, no_show_fee_pct) WHERE id = $5 RETURNING *',
      [input.basePriceCents ?? null, input.name ?? null, input.cancellationPolicy ?? null, input.noShowFeePct ?? null, request.params.ratePlanId]
    );
    return row;
  });
}

export { ValidationError };
