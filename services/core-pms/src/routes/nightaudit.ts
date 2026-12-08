import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { NotFoundError } from '@sistema/shared';
import type { Db, QueryRow } from '../db';

function cast<T>(rows: QueryRow[]): T[] {
  return rows as unknown as T[];
}

function isoDay(value: unknown): string {
  return new Date(String(value)).toISOString().slice(0, 10);
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function registerNightAuditRoutes(app: FastifyInstance, db: Db): void {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/night-audit', async (request) => {
    const input = z.object({ businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(request.body ?? {});
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const date = input.businessDate ?? todayUtc();

    const existing = await db.queryOne('SELECT * FROM night_audits WHERE hotel_id = $1 AND business_date = $2::date', [
      request.params.hotelId,
      date
    ]);
    if (existing) return existing;

    const noShowRows = cast<{ id: string; total_cents: number; rate_plan_id: string | null; code: string }>(
      await db.query(
        "SELECT * FROM reservations WHERE hotel_id = $1 AND status = 'confirmed' AND check_out < $2::date",
        [request.params.hotelId, date]
      )
    );
    let noShowFeeCents = 0;
    for (const reservation of noShowRows) {
      let fee = 0;
      if (reservation.rate_plan_id) {
        const plan = await db.queryOne<{ no_show_fee_pct: number }>('SELECT no_show_fee_pct FROM rate_plans WHERE id = $1', [
          reservation.rate_plan_id
        ]);
        fee = Math.round((Number(reservation.total_cents) * Number(plan?.no_show_fee_pct ?? 100)) / 100);
      } else {
        fee = Number(reservation.total_cents);
      }
      if (fee > 0) {
        await db.query(
          'INSERT INTO reservation_charges (id, reservation_id, description, amount_cents) VALUES ($1, $2, $3, $4)',
          [randomUUID(), reservation.id, `Cargo por no-show (reserva ${reservation.code})`, fee]
        );
      }
      noShowFeeCents += fee;
      await db.query("UPDATE reservations SET status = 'no_show' WHERE id = $1", [reservation.id]);
    }

    const stats = await db.queryOne<QueryRow>(
      `SELECT
         COUNT(*) FILTER (WHERE status IN ('confirmed','checked_in','checked_out') AND check_in < $2::date AND check_out >= $2::date) AS rooms_sold,
         COALESCE(SUM(total_cents) FILTER (WHERE status IN ('confirmed','checked_in','checked_out') AND check_in < $2::date AND check_out >= $2::date), 0) AS revenue_cents,
         COUNT(*) FILTER (WHERE check_in = $2::date AND status IN ('confirmed','checked_in')) AS arrivals,
         COUNT(*) FILTER (WHERE check_out = $2::date AND status IN ('checked_in','checked_out')) AS departures
       FROM reservations WHERE hotel_id = $1`,
      [request.params.hotelId, date]
    );
    const roomsTotal = await db.queryOne<{ count: string }>('SELECT COUNT(*) AS count FROM rooms WHERE hotel_id = $1', [
      request.params.hotelId
    ]);
    const totalRooms = Number(roomsTotal?.count ?? 0);
    const roomsSold = Number(stats?.rooms_sold ?? 0);
    const revenueCents = Number(stats?.revenue_cents ?? 0);

    const audit = await db.queryOne(
      `INSERT INTO night_audits
         (id, hotel_id, business_date, rooms_sold, total_rooms, occupancy_pct, adr_cents, revpar_cents, arrivals, departures, no_shows, no_show_fee_cents)
       VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (hotel_id, business_date) DO UPDATE SET
         rooms_sold = EXCLUDED.rooms_sold, total_rooms = EXCLUDED.total_rooms, occupancy_pct = EXCLUDED.occupancy_pct,
         adr_cents = EXCLUDED.adr_cents, revpar_cents = EXCLUDED.revpar_cents, arrivals = EXCLUDED.arrivals,
         departures = EXCLUDED.departures, no_shows = EXCLUDED.no_shows, no_show_fee_cents = EXCLUDED.no_show_fee_cents
       RETURNING *`,
      [
        randomUUID(),
        request.params.hotelId,
        date,
        roomsSold,
        totalRooms,
        totalRooms === 0 ? 0 : Math.round((roomsSold / totalRooms) * 10000) / 100,
        roomsSold === 0 ? 0 : Math.round(revenueCents / roomsSold),
        totalRooms === 0 ? 0 : Math.round(revenueCents / totalRooms),
        Number(stats?.arrivals ?? 0),
        Number(stats?.departures ?? 0),
        noShowRows.length,
        noShowFeeCents
      ]
    );
    return audit;
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/night-audits', async (request) => {
    const query = z.object({ limit: z.coerce.number().int().min(1).max(180).default(30) }).parse(request.query);
    return cast(
      await db.query(
        'SELECT * FROM night_audits WHERE hotel_id = $1 ORDER BY business_date DESC LIMIT $2',
        [request.params.hotelId, query.limit]
      )
    );
  });

  app.get<{ Params: { hotelId: string; date: string } }>('/hotels/:hotelId/night-audit/:date/report', async (request, reply) => {
    const audit = await db.queryOne('SELECT * FROM night_audits WHERE hotel_id = $1 AND business_date = $2::date', [
      request.params.hotelId,
      request.params.date
    ]);
    if (!audit) throw NotFoundError(`no night audit for ${request.params.date}; run POST /hotels/:id/night-audit first`);

    const arrivals = cast<QueryRow>(
      await db.query(
        `SELECT r.code, r.check_in, r.check_out, r.adults + r.children AS guests, r.total_cents, g.first_name, g.last_name, rt.name AS room_type
         FROM reservations r
         LEFT JOIN guests g ON g.id = r.guest_id
         LEFT JOIN room_types rt ON rt.id = r.room_type_id
         WHERE r.hotel_id = $1 AND r.check_in = $2::date AND r.status IN ('confirmed','checked_in')
         ORDER BY r.code`,
        [request.params.hotelId, request.params.date]
      )
    );
    const departures = cast<QueryRow>(
      await db.query(
        `SELECT r.code, r.total_cents, g.first_name, g.last_name, rt.name AS room_type,
                r.total_cents + COALESCE((SELECT SUM(amount_cents) FROM reservation_charges c WHERE c.reservation_id = r.id), 0)
                  - COALESCE((SELECT SUM(amount_cents) FROM reservation_payments p WHERE p.reservation_id = r.id), 0) AS balance_cents
         FROM reservations r
         LEFT JOIN guests g ON g.id = r.guest_id
         LEFT JOIN room_types rt ON rt.id = r.room_type_id
         WHERE r.hotel_id = $1 AND r.check_out = $2::date AND r.status IN ('checked_in','checked_out')
         ORDER BY r.code`,
        [request.params.hotelId, request.params.date]
      )
    );
    const noShows = cast<QueryRow>(
      await db.query(
        `SELECT r.code, r.total_cents, g.first_name, g.last_name,
                COALESCE((SELECT SUM(amount_cents) FROM reservation_charges c WHERE c.reservation_id = r.id AND c.description LIKE 'Cargo por no-show%'), 0) AS fee_cents
         FROM reservations r
         LEFT JOIN guests g ON g.id = r.guest_id
         WHERE r.hotel_id = $1 AND r.status = 'no_show' AND r.check_out < $2::date
         ORDER BY r.code`,
        [request.params.hotelId, request.params.date]
      )
    );
    const tomorrow = addDays(isoDay(audit.business_date), 1);
    const outOfOrder = cast<QueryRow>(
      await db.query("SELECT number, status FROM rooms WHERE hotel_id = $1 AND status IN ('dirty','out_of_service') ORDER BY number", [
        request.params.hotelId
      ])
    );
    reply.header('x-business-date', request.params.date);
    return {
      hotelId: request.params.hotelId,
      businessDate: request.params.date,
      nextBusinessDate: tomorrow,
      audit,
      arrivals,
      departures,
      noShows,
      roomsToClean: outOfOrder
    };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/pickup', async (request) => {
    const query = z
      .object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), days: z.coerce.number().int().min(1).max(365).default(30) })
      .parse(request.query);
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const from = query.from ?? todayUtc();
    const rows = cast<QueryRow>(
      await db.query(
        `SELECT d::text AS stay_date,
                COUNT(r.id) AS rooms_sold,
                COALESCE(SUM(r.total_cents), 0) AS revenue_cents
         FROM generate_series($2::date, $2::date + ($3 - 1), interval '1 day') d
         LEFT JOIN reservations r
           ON r.hotel_id = $1
          AND r.check_in <= d
          AND r.check_out > d
          AND r.status IN ('confirmed','checked_in','checked_out')
         GROUP BY d ORDER BY d`,
        [request.params.hotelId, from, query.days]
      )
    );
    return cast(rows.map((row) => ({ ...row, rooms_sold: Number(row.rooms_sold), revenue_cents: Number(row.revenue_cents) })));
  });
}
