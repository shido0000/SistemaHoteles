import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { NotFoundError, ValidationError } from '@sistema/shared';
import type { Db, QueryRow } from '../db';

function cast<T>(rows: QueryRow[]): T[] {
  return rows as unknown as T[];
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

interface RestrictionRow {
  id: string;
  hotelId: string;
  roomTypeId: string | null;
  fromDate: string;
  toDate: string;
  minStay: number | null;
  closedToArrival: boolean;
  closedToDeparture: boolean;
}

function mapRow(row: QueryRow): RestrictionRow {
  return {
    id: String(row.id),
    hotelId: String(row.hotel_id),
    roomTypeId: row.room_type_id ? String(row.room_type_id) : null,
    fromDate: row.from_date instanceof Date ? row.from_date.toISOString().slice(0, 10) : String(row.from_date).slice(0, 10),
    toDate: row.to_date instanceof Date ? row.to_date.toISOString().slice(0, 10) : String(row.to_date).slice(0, 10),
    minStay: row.min_stay === null || row.min_stay === undefined ? null : Number(row.min_stay),
    closedToArrival: Boolean(row.closed_to_arrival),
    closedToDeparture: Boolean(row.closed_to_departure)
  };
}

export function registerRestrictionRoutes(app: FastifyInstance, db: Db): void {
  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/restrictions', async (request) => {
    const query = z
      .object({ from: isoDate.optional(), to: isoDate.optional(), roomTypeId: z.string().uuid().optional() })
      .parse(request.query);
    const conditions = ['hotel_id = $1'];
    const params: unknown[] = [request.params.hotelId];
    if (query.from) {
      params.push(query.from);
      conditions.push(`to_date >= $${params.length}::date`);
      params.push(query.to ?? query.from);
      conditions.push(`from_date <= $${params.length}::date`);
    }
    if (query.roomTypeId) {
      params.push(query.roomTypeId);
      conditions.push(`(room_type_id = $${params.length}::uuid OR room_type_id IS NULL)`);
    }
    const rows = cast<QueryRow>(
      await db.query(
        `SELECT * FROM rate_restrictions WHERE ${conditions.join(' AND ')} ORDER BY from_date, created_at`,
        params
      )
    );
    return rows.map(mapRow);
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/restrictions', async (request, reply) => {
    const input = z
      .object({
        roomTypeId: z.string().uuid().optional().nullable(),
        fromDate: isoDate,
        toDate: isoDate,
        minStay: z.coerce.number().int().min(1).max(30).optional().nullable(),
        closedToArrival: z.coerce.boolean().default(false),
        closedToDeparture: z.coerce.boolean().default(false)
      })
      .parse(request.body);
    if (input.toDate < input.fromDate) throw ValidationError('toDate must be on or after fromDate');
    if (input.roomTypeId) {
      const roomType = await db.queryOne('SELECT id FROM room_types WHERE id = $1 AND hotel_id = $2', [
        input.roomTypeId,
        request.params.hotelId
      ]);
      if (!roomType) throw NotFoundError(`room type ${input.roomTypeId} not found`);
    }
    if (!input.minStay && !input.closedToArrival && !input.closedToDeparture) {
      throw ValidationError('at least one restriction is required (minStay, closedToArrival or closedToDeparture)');
    }
    const row = await db.queryOne(
      `INSERT INTO rate_restrictions (id, hotel_id, room_type_id, from_date, to_date, min_stay, closed_to_arrival, closed_to_departure)
       VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8) RETURNING *`,
      [
        randomUUID(),
        request.params.hotelId,
        input.roomTypeId ?? null,
        input.fromDate,
        input.toDate,
        input.minStay ?? null,
        input.closedToArrival,
        input.closedToDeparture
      ]
    );
    reply.code(201);
    return mapRow(row as QueryRow);
  });

  app.delete<{ Params: { id: string } }>('/restrictions/:id', async (request) => {
    const row = await db.queryOne('DELETE FROM rate_restrictions WHERE id = $1 RETURNING id', [request.params.id]);
    if (!row) throw NotFoundError(`restriction ${request.params.id} not found`);
    return { id: String(row.id), deleted: true };
  });
}
