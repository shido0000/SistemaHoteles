import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, NotFoundError, ConflictError } from '@sistema/service-kit';
import { issueLockCredential, setBmsState } from './providers';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export async function registerRoutes(app: FastifyInstance, db: Db): Promise<void> {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/sensor-readings', async (request, reply) => {
    const input = z
      .object({
        sensorType: z.enum(['temperature', 'humidity', 'energy', 'water', 'co2', 'occupancy_motion']),
        zone: z.string().min(1).optional(),
        value: z.number().finite(),
        unit: z.string().min(1),
        recordedAt: z.string().datetime().optional()
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO sensor_readings (id, hotel_id, sensor_type, zone, value, unit, recorded_at) VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now())) RETURNING *',
      [id, request.params.hotelId, input.sensorType, input.zone ?? null, input.value, input.unit, input.recordedAt ?? null]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/sensor-readings', async (request) => {
    const query = z
      .object({
        sensorType: z.string().optional(),
        from: z.string().datetime().optional(),
        to: z.string().datetime().optional(),
        limit: z.coerce.number().int().positive().max(1000).optional()
      })
      .parse(request.query);
    return cast(
      await db.query(
        `SELECT * FROM sensor_readings WHERE hotel_id = $1
           AND ($2::text IS NULL OR sensor_type = $2)
           AND ($3::timestamptz IS NULL OR recorded_at >= $3::timestamptz)
           AND ($4::timestamptz IS NULL OR recorded_at <= $4::timestamptz)
         ORDER BY recorded_at DESC LIMIT $5`,
        [request.params.hotelId, query.sensorType ?? null, query.from ?? null, query.to ?? null, query.limit ?? 200]
      )
    );
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/energy-report', async (request) => {
    const query = z.object({ from: isoDate.optional(), to: isoDate.optional() }).parse(request.query);
    const rows = cast(
      await db.query(
        `SELECT sensor_type, unit,
                SUM(value) AS total_value,
                AVG(value) AS avg_value,
                MAX(value) AS max_value,
                COUNT(*) AS readings
         FROM sensor_readings
         WHERE hotel_id = $1 AND sensor_type IN ('energy', 'water')
           AND ($2::date IS NULL OR recorded_at::date >= $2::date)
           AND ($3::date IS NULL OR recorded_at::date <= $3::date)
         GROUP BY sensor_type, unit`,
        [request.params.hotelId, query.from ?? null, query.to ?? null]
      )
    );
    const byType: Record<string, { unit: string; total: number; avg: number; max: number; readings: number }> = {};
    for (const row of rows as Array<{ sensor_type: string; unit: string; total_value: string; avg_value: string; max_value: string; readings: string }>) {
      byType[row.sensor_type] = {
        unit: row.unit,
        total: Number(row.total_value),
        avg: Number(row.avg_value),
        max: Number(row.max_value),
        readings: Number(row.readings)
      };
    }
    return { hotelId: request.params.hotelId, from: query.from ?? null, to: query.to ?? null, consumption: byType };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/wifi-vouchers', async (request, reply) => {
    const input = z
      .object({
        days: z.number().int().positive().max(365),
        quantity: z.number().int().positive().max(100).default(1)
      })
      .parse(request.body);
    const created: unknown[] = [];
    for (let i = 0; i < input.quantity; i++) {
      const id = randomUUID();
      const code = `WIFI-${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
      const row = await db.queryOne(
        'INSERT INTO wifi_vouchers (id, hotel_id, code, days) VALUES ($1, $2, $3, $4) RETURNING *',
        [id, request.params.hotelId, code, input.days]
      );
      created.push(row);
    }
    reply.code(201);
    return created;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/wifi-vouchers', async (request) => {
    return cast(await db.query('SELECT * FROM wifi_vouchers WHERE hotel_id = $1 ORDER BY created_at DESC', [request.params.hotelId]));
  });

  app.post<{ Body: unknown }>('/wifi-vouchers/use', async (request) => {
    const input = z.object({ code: z.string().min(1), usedBy: z.string().min(1) }).parse(request.body);
    const voucher = await db.queryOne('SELECT * FROM wifi_vouchers WHERE code = $1', [input.code]);
    if (!voucher) throw NotFoundError(`wifi voucher ${input.code} not found`);
    if (voucher.status !== 'available') throw ConflictError(`wifi voucher ${input.code} is not available`);
    const row = await db.queryOne(
      "UPDATE wifi_vouchers SET status = 'used', used_by = $2 WHERE id = $1 AND status = 'available' RETURNING *",
      [voucher.id, input.usedBy]
    );
    return row;
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/lock-events', async (request, reply) => {
    const input = z
      .object({
        roomNumber: z.string().min(1),
        action: z.enum(['lock', 'unlock']),
        source: z.enum(['mobile_key', 'card', 'reception', 'staff'])
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO lock_events (id, hotel_id, room_number, action, source) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [id, request.params.hotelId, input.roomNumber, input.action, input.source]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/lock-events', async (request) => {
    const query = z.object({ roomNumber: z.string().optional(), limit: z.coerce.number().int().positive().max(1000).optional() }).parse(request.query);
    return cast(
      await db.query(
        `SELECT * FROM lock_events WHERE hotel_id = $1
           AND ($2::text IS NULL OR room_number = $2)
         ORDER BY created_at DESC LIMIT $3`,
        [request.params.hotelId, query.roomNumber ?? null, query.limit ?? 200]
      )
    );
  });

  app.post<{ Params: { roomNumber: string }; Body: unknown }>('/rooms/:roomNumber/lock-credential', async (request) => {
    const input = z
      .object({
        hotelId: z.string().uuid(),
        validFrom: z.string().datetime(),
        validUntil: z.string().datetime()
      })
      .parse(request.body);
    const credential = await issueLockCredential(request.params.roomNumber, input.validFrom, input.validUntil);
    await db.query('INSERT INTO lock_events (id, hotel_id, room_number, action, source) VALUES ($1, $2, $3, $4, $5)', [
      randomUUID(), input.hotelId, request.params.roomNumber, 'unlock', 'mobile_key'
    ]);
    return { roomNumber: request.params.roomNumber, ...credential };
  });

  app.post<{ Params: { roomNumber: string }; Body: unknown }>('/rooms/:roomNumber/bms/mode', async (request) => {
    const input = z
      .object({
        hotelId: z.string().uuid(),
        mode: z.enum(['comfort', 'eco', 'unoccupied', 'off'])
      })
      .parse(request.body);
    const result = await setBmsState(request.params.roomNumber, input.mode);
    await db.query(
      'INSERT INTO sensor_readings (id, hotel_id, sensor_type, zone, value, unit) VALUES ($1, $2, $3, $4, $5, $6)',
      [randomUUID(), input.hotelId, 'temperature', `room:${request.params.roomNumber}`, 0, `bms_mode:${result.applied}`]
    );
    return { roomNumber: request.params.roomNumber, ...result };
  });
}
