import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { NotFoundError, ValidationError, computeNightlyAvailability, nightsBetween } from '@sistema/shared';
import type { Db, QueryRow } from '../db';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

interface RoomTypeRow {
  id: string;
  code: string;
  name: string;
  max_occupancy: number;
  total_rooms: number;
}

interface ReservationStayRow {
  room_type_id: string;
  check_in: string;
  check_out: string;
  status: string;
}

function cast<T>(rows: QueryRow[]): T[] {
  return rows as unknown as T[];
}

async function requireHotel(db: Db, hotelId: string): Promise<QueryRow> {
  const hotel = await db.queryOne('SELECT * FROM hotels WHERE id = $1', [hotelId]);
  if (!hotel) throw NotFoundError(`hotel ${hotelId} not found`);
  return hotel;
}

export async function registerAvailabilityRoutes(app: FastifyInstance, db: Db): Promise<void> {
  app.get<{ Querystring: unknown }>('/chain/availability', async (request) => {
    const query = z
      .object({ from: isoDate, to: isoDate, city: z.string().max(80).optional() })
      .refine((v) => v.to > v.from, { message: 'to must be after from' })
      .parse(request.query);
    const hotels = cast<{ id: string; name: string; city: string | null }>(
      await db.query('SELECT id, name, city FROM hotels WHERE ($1::text IS NULL OR city = $1) ORDER BY name', [
        query.city ?? null
      ])
    );
    const nights = nightsBetween(query.from, query.to);
    const results = [];
    for (const hotel of hotels) {
      const roomTypes = cast<RoomTypeRow>(
        await db.query('SELECT * FROM room_types WHERE hotel_id = $1 ORDER BY code', [hotel.id])
      );
      const reservations = cast<ReservationStayRow>(
        await db.query(
          `SELECT room_type_id, check_in::text AS check_in, check_out::text AS check_out, status
           FROM reservations
           WHERE hotel_id = $1 AND status IN ('pending', 'confirmed', 'checked_in')
             AND check_in < $3::date AND check_out > $2::date`,
          [hotel.id, query.from, query.to]
        )
      );
      const prices = cast<{ room_type_id: string; min_price: string }>(
        await db.query(
          'SELECT room_type_id, MIN(base_price_cents)::text AS min_price FROM rate_plans WHERE room_type_id = ANY($1::uuid[]) GROUP BY room_type_id',
          [roomTypes.map((rt) => rt.id)]
        )
      );
      const priceByType = new Map(prices.map((p) => [p.room_type_id, Number(p.min_price)]));
      const roomTypesOut = roomTypes.map((roomType) => {
        const nightly = computeNightlyAvailability(
          nights,
          roomType.total_rooms,
          reservations
            .filter((r) => r.room_type_id === roomType.id)
            .map((r) => ({ checkIn: r.check_in, checkOut: r.check_out, status: r.status }))
        );
        return {
          id: roomType.id,
          code: roomType.code,
          name: roomType.name,
          maxOccupancy: roomType.max_occupancy,
          minAvailable: Math.min(...nightly.map((n) => n.available)),
          fromPriceCents: priceByType.get(roomType.id) ?? null
        };
      });
      results.push({
        hotelId: hotel.id,
        name: hotel.name,
        city: hotel.city,
        roomTypes: roomTypesOut,
        bookable: roomTypesOut.some((rt) => rt.minAvailable > 0)
      });
    }
    return { from: query.from, to: query.to, city: query.city ?? null, hotels: results };
  });
  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/availability', async (request) => {
    await requireHotel(db, request.params.hotelId);
    const query = z.object({ from: isoDate, to: isoDate }).parse(request.query);
    if (query.to <= query.from) {
      throw ValidationError('to must be after from');
    }
    const nights = nightsBetween(query.from, query.to);
    const roomTypes = await db.query('SELECT * FROM room_types WHERE hotel_id = $1 ORDER BY code', [request.params.hotelId]);
    const reservations = await db.query(
      `SELECT room_type_id, check_in::text AS check_in, check_out::text AS check_out, status
       FROM reservations
       WHERE hotel_id = $1 AND status IN ('pending', 'confirmed', 'checked_in')
         AND check_in < $3::date AND check_out > $2::date`,
      [request.params.hotelId, query.from, query.to]
    );

    return {
      hotelId: request.params.hotelId,
      from: query.from,
      to: query.to,
      roomTypes: cast<RoomTypeRow>(roomTypes).map((roomType) => ({
        id: roomType.id,
        code: roomType.code,
        name: roomType.name,
        maxOccupancy: roomType.max_occupancy,
        totalRooms: roomType.total_rooms,
        nights: computeNightlyAvailability(
          nights,
          roomType.total_rooms,
          cast<ReservationStayRow>(reservations)
            .filter((r) => r.room_type_id === roomType.id)
            .map((r) => ({ checkIn: r.check_in, checkOut: r.check_out, status: r.status }))
        )
      }))
    };
  });
}
