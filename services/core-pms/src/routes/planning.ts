import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ConflictError, NotFoundError, ValidationError } from '@sistema/shared';
import type { Db, QueryRow } from '../db';
import { serializeReservation } from './reservations';

function cast<T>(rows: QueryRow[]): T[] {
  return rows as unknown as T[];
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

function dayList(from: string, to: string): string[] {
  const days: string[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d < end) {
    days.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return days;
}

export function registerPlanningRoutes(app: FastifyInstance, db: Db): void {
  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/tape-chart', async (request) => {
    const query = z
      .object({ from: isoDate, to: isoDate })
      .refine((v) => v.to > v.from, { message: 'to must be after from' })
      .parse(request.query);
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const days = dayList(query.from, query.to).slice(0, 62);

    const rooms = cast<{ id: string; number: string; room_type_id: string; status: string; floor: number | null }>(
      await db.query('SELECT id, number, room_type_id, status, floor FROM rooms WHERE hotel_id = $1 ORDER BY number', [
        request.params.hotelId
      ])
    );
    const reservations = cast<{
      id: string;
      code: string;
      room_id: string | null;
      status: string;
      check_in: string;
      check_out: string;
    }>(
      await db.query(
        `SELECT id, code, room_id, status, check_in, check_out FROM reservations
         WHERE hotel_id = $1 AND room_id IS NOT NULL AND status IN ('confirmed','checked_in','checked_out')
         AND check_in < $3::date AND check_out > $2::date`,
        [request.params.hotelId, query.from, query.to]
      )
    );
    const byRoom = new Map<string, typeof reservations>();
    for (const r of reservations) {
      if (!r.room_id) continue;
      const list = byRoom.get(r.room_id) ?? [];
      list.push(r);
      byRoom.set(r.room_id, list);
    }
    return {
      hotelId: request.params.hotelId,
      from: query.from,
      to: query.to,
      days,
      rooms: rooms.map((room) => ({
        id: room.id,
        number: room.number,
        roomTypeId: room.room_type_id,
        housekeepingStatus: room.status,
        floor: room.floor,
        days: Object.fromEntries(
          days.map((day) => {
            const stay = (byRoom.get(room.id) ?? []).find(
              (r) => day >= new Date(r.check_in).toISOString().slice(0, 10) && day < new Date(r.check_out).toISOString().slice(0, 10)
            );
            return [day, stay ? { code: stay.code, status: stay.status } : null];
          })
        )
      }))
    };
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/assign-room', async (request) => {
    const input = z.object({ roomId: z.string().uuid().nullable() }).parse(request.body ?? {});
    const reservation = await db.queryOne<QueryRow>('SELECT * FROM reservations WHERE code = $1', [request.params.code]);
    if (!reservation) throw NotFoundError(`reservation ${request.params.code} not found`);
    if (!['confirmed', 'checked_in'].includes(String(reservation.status))) {
      throw ValidationError(`cannot assign a room to a ${String(reservation.status)} reservation`);
    }
    if (!input.roomId) {
      const row = await db.queryOne('UPDATE reservations SET room_id = NULL WHERE id = $1 RETURNING *', [reservation.id]);
      return serializeReservation(row as QueryRow);
    }
    const room = await db.queryOne<{ id: string; hotel_id: string; room_type_id: string; status: string }>(
      'SELECT * FROM rooms WHERE id = $1',
      [input.roomId]
    );
    if (!room) throw NotFoundError(`room ${input.roomId} not found`);
    if (room.hotel_id !== reservation.hotel_id) throw ValidationError('room belongs to another hotel');
    if (room.room_type_id !== reservation.room_type_id) throw ValidationError('room type mismatch');
    if (room.status === 'out_of_service') throw ValidationError('room is out of service');
    const overlap = await db.queryOne(
      `SELECT code FROM reservations
       WHERE room_id = $1 AND id <> $2 AND status IN ('confirmed','checked_in')
       AND check_in < $4::date AND check_out > $3::date`,
      [input.roomId, reservation.id, reservation.check_in, reservation.check_out]
    );
    if (overlap) throw ConflictError(`room already occupied by ${String((overlap as { code: string }).code)}`);
    const row = await db.queryOne('UPDATE reservations SET room_id = $2 WHERE id = $1 RETURNING *', [reservation.id, input.roomId]);
    return serializeReservation(row as QueryRow);
  });

  app.post<{ Params: { roomId: string }; Body: unknown }>('/rooms/:roomId/status', async (request) => {
    const input = z.object({ status: z.enum(['clean', 'dirty', 'inspected', 'out_of_service']) }).parse(request.body ?? {});
    const room = await db.queryOne('UPDATE rooms SET status = $2 WHERE id = $1 RETURNING id, number, status', [
      request.params.roomId,
      input.status
    ]);
    if (!room) throw NotFoundError(`room ${request.params.roomId} not found`);
    return room;
  });
}
