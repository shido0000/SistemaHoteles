import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, NotFoundError } from '@sistema/service-kit';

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

export async function registerRoutes(app: FastifyInstance, db: Db): Promise<void> {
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
