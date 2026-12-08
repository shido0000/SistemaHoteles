import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, NotFoundError, PmsClient } from '@sistema/service-kit';

export interface EtlResult {
  reservations: number;
  charges: number;
  sensorReadings: number;
}

export async function runEtl(db: Db): Promise<EtlResult> {
  await db.query('TRUNCATE dw_fact_reservations');
  await db.query('TRUNCATE dw_fact_charges');
  await db.query('TRUNCATE dw_fact_sensor_readings');

  await db.query(
    `INSERT INTO dw_fact_reservations
       (reservation_id, hotel_id, code, channel, status, check_in, check_out, nights, adults, children, total_cents, created_at)
     SELECT id, hotel_id, code, channel, status, check_in, check_out,
            GREATEST((check_out - check_in), 0), adults, children, total_cents, created_at
     FROM reservations
     ON CONFLICT (reservation_id) DO NOTHING`
  );

  await db.query(
    `INSERT INTO dw_fact_charges (id, reservation_id, hotel_id, description, amount_cents, posted_at)
     SELECT c.id, c.reservation_id, r.hotel_id, c.description, c.amount_cents, c.posted_at
     FROM reservation_charges c
     JOIN reservations r ON r.id = c.reservation_id
     ON CONFLICT (id) DO NOTHING`
  );

  await db.query(
    `INSERT INTO dw_fact_sensor_readings (id, hotel_id, sensor_type, zone, value, unit, recorded_at)
     SELECT id, hotel_id, sensor_type, zone, value, unit, recorded_at
     FROM sensor_readings
     ON CONFLICT (id) DO NOTHING`
  );

  const counts = await db.queryOne<{ reservations: string; charges: string; sensors: string }>(
    `SELECT
       (SELECT COUNT(*) FROM dw_fact_reservations) AS reservations,
       (SELECT COUNT(*) FROM dw_fact_charges) AS charges,
       (SELECT COUNT(*) FROM dw_fact_sensor_readings) AS sensors`
  );
  return {
    reservations: Number(counts?.reservations ?? 0),
    charges: Number(counts?.charges ?? 0),
    sensorReadings: Number(counts?.sensors ?? 0)
  };
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export async function registerRoutes(app: FastifyInstance, db: Db, pms?: PmsClient): Promise<void> {
  app.post('/etl/run', async () => {
    const result = await runEtl(db);
    return { etl: 'completed', ...result };
  });

  app.get<{ Querystring: { hotelId?: string; from?: string; to?: string } }>('/dashboards/reservations', async (request) => {
    const input = z
      .object({ hotelId: z.string().uuid(), from: isoDate.optional(), to: isoDate.optional() })
      .parse(request.query);
    const params: string[] = [input.hotelId];
    let where = 'hotel_id = $1';
    if (input.from) {
      params.push(input.from);
      where += ` AND check_in >= $${params.length}`;
    }
    if (input.to) {
      params.push(input.to);
      where += ` AND check_in < $${params.length}`;
    }
    const byChannel = await db.query(
      `SELECT channel, COUNT(*) AS reservations, SUM(total_cents) AS revenue_cents, AVG(total_cents) AS avg_total_cents
       FROM dw_fact_reservations WHERE ${where} GROUP BY channel ORDER BY revenue_cents DESC`,
      params
    );
    const byStatus = await db.query(
      `SELECT status, COUNT(*) AS reservations FROM dw_fact_reservations WHERE ${where} GROUP BY status`,
      params
    );
    const totals = await db.queryOne<{ count: string; revenue: string; nights: string }>(
      `SELECT COUNT(*) AS count, COALESCE(SUM(total_cents), 0) AS revenue, COALESCE(SUM(nights), 0) AS nights
       FROM dw_fact_reservations WHERE ${where}`,
      params
    );
    return {
      hotelId: input.hotelId,
      totals: {
        reservations: Number(totals?.count ?? 0),
        revenueCents: Number(totals?.revenue ?? 0),
        nights: Number(totals?.nights ?? 0)
      },
      byChannel: cast<{ channel: string; reservations: string; revenue_cents: string; avg_total_cents: string }>(byChannel).map((r) => ({
        channel: r.channel,
        reservations: Number(r.reservations),
        revenueCents: Number(r.revenue_cents),
        avgTotalCents: Math.round(Number(r.avg_total_cents))
      })),
      byStatus: cast<{ status: string; reservations: string }>(byStatus).map((r) => ({
        status: r.status,
        reservations: Number(r.reservations)
      }))
    };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/pickup-snapshots/run', async (request, reply) => {
    if (!pms) throw new Error('pickup snapshots require PMS_BASE_URL');
    const input = z.object({ days: z.coerce.number().int().min(1).max(120).default(30) }).parse(request.body ?? {});
    const rows = await pms.request<Array<{ stay_date: string; rooms_sold: number; revenue_cents: number }>>(
      'GET',
      `/hotels/${request.params.hotelId}/pickup?days=${input.days}`
    );
    const capturedAt = new Date();
    for (const row of rows) {
      await db.query(
        'INSERT INTO pickup_snapshots (id, hotel_id, stay_date, rooms_sold, revenue_cents, captured_at) VALUES ($1, $2, $3::date, $4, $5, $6)',
        [randomUUID(), request.params.hotelId, row.stay_date, row.rooms_sold, row.revenue_cents, capturedAt]
      );
    }
    reply.code(201);
    return { captured: rows.length, capturedAt: capturedAt.toISOString() };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/pickup-trend', async (request) => {
    const input = z
      .object({ stayDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
      .parse(request.query);
    const rows = cast<{ stay_date: string; rooms_sold: number; revenue_cents: number; captured_at: string }>(
      await db.query(
        'SELECT stay_date::text, rooms_sold, revenue_cents, captured_at FROM pickup_snapshots WHERE hotel_id = $1 AND stay_date = $2::date ORDER BY captured_at',
        [request.params.hotelId, input.stayDate]
      )
    );
    if (rows.length === 0) throw NotFoundError(`no pickup snapshots for stay date ${input.stayDate}`);
    const first = rows[0];
    const last = rows[rows.length - 1];
    return {
      hotelId: request.params.hotelId,
      stayDate: input.stayDate,
      series: rows.map((r) => ({ capturedAt: r.captured_at, roomsSold: r.rooms_sold, revenueCents: r.revenue_cents })),
      pickup: {
        roomsSoldGained: last.rooms_sold - first.rooms_sold,
        revenueCentsGained: last.revenue_cents - first.revenue_cents
      }
    };
  });

  app.get<{ Querystring: { hotelId?: string; from?: string; to?: string } }>('/dashboards/esg', async (request) => {
    const input = z
      .object({ hotelId: z.string().uuid(), from: isoDate.optional(), to: isoDate.optional() })
      .parse(request.query);
    const params: string[] = [input.hotelId];
    let where = 'hotel_id = $1';
    if (input.from) {
      params.push(input.from);
      where += ` AND recorded_at >= $${params.length}::timestamptz`;
    }
    if (input.to) {
      params.push(`${input.to} 23:59:59`);
      where += ` AND recorded_at <= $${params.length}::timestamptz`;
    }
    const byType = await db.query(
      `SELECT sensor_type, unit,
              COUNT(*) AS readings,
              SUM(value) AS total_value,
              AVG(value) AS avg_value,
              MAX(recorded_at) AS last_reading
       FROM dw_fact_sensor_readings
       WHERE ${where}
       GROUP BY sensor_type, unit
       ORDER BY sensor_type`,
      params
    );
    const byMonth = await db.query(
      `SELECT to_char(date_trunc('month', recorded_at), 'YYYY-MM') AS month, sensor_type, unit,
              SUM(value) AS total_value
       FROM dw_fact_sensor_readings
       WHERE ${where}
       GROUP BY 1, sensor_type, unit
       ORDER BY 1, sensor_type`,
      params
    );
    if (!byType.length) throw NotFoundError(`no sensor data for hotel ${input.hotelId}`);
    return {
      hotelId: input.hotelId,
      byType: cast(byType),
      byMonth: cast(byMonth)
    };
  });
}
