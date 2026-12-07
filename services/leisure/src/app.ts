import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, PmsClient, ConflictError, NotFoundError } from '@sistema/service-kit';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

function eventTotal(pax: number, menuCentsPerPax: number, dailyRateCents: number): number {
  return pax * menuCentsPerPax + dailyRateCents;
}

export async function registerRoutes(app: FastifyInstance, db: Db, pms: PmsClient): Promise<void> {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/spa-services', async (request, reply) => {
    const input = z
      .object({
        name: z.string().min(1),
        durationMin: z.coerce.number().int().min(15),
        priceCents: z.coerce.number().int().min(0)
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO spa_services (id, hotel_id, name, duration_min, price_cents) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [id, request.params.hotelId, input.name, input.durationMin, input.priceCents]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/spa-services', async (request) => {
    return cast(await db.query('SELECT * FROM spa_services WHERE hotel_id = $1 AND active ORDER BY name', [request.params.hotelId]));
  });

  app.post<{ Body: unknown }>('/spa/appointments', async (request, reply) => {
    const input = z
      .object({
        hotelId: z.string().uuid(),
        serviceId: z.string().uuid(),
        reservationCode: z.string().optional(),
        guestName: z.string().min(1),
        startsAt: z.string().min(10)
      })
      .parse(request.body);
    const service = await db.queryOne('SELECT * FROM spa_services WHERE id = $1 AND active', [input.serviceId]);
    if (!service) throw NotFoundError(`spa service ${input.serviceId} not found`);
    const clash = await db.queryOne(
      `SELECT id FROM spa_appointments
       WHERE service_id = $1 AND status = 'booked' AND starts_at = $2::timestamptz`,
      [input.serviceId, input.startsAt]
    );
    if (clash) throw ConflictError('slot already booked');
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO spa_appointments (id, hotel_id, service_id, reservation_code, guest_name, starts_at)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz) RETURNING *`,
      [id, input.hotelId, input.serviceId, input.reservationCode ?? null, input.guestName, input.startsAt]
    );
    reply.code(201);
    return row;
  });

  app.post<{ Params: { id: string } }>('/spa/appointments/:id/complete', async (request) => {
    const appointment = await db.queryOne('SELECT * FROM spa_appointments WHERE id = $1', [request.params.id]);
    if (!appointment) throw NotFoundError(`appointment ${request.params.id} not found`);
    if (appointment.status !== 'booked') throw ConflictError(`appointment is ${String(appointment.status)}`);
    const row = await db.queryOne("UPDATE spa_appointments SET status = 'done' WHERE id = $1 RETURNING *", [request.params.id]);
    if (appointment.reservation_code) {
      const service = await db.queryOne('SELECT * FROM spa_services WHERE id = $1', [appointment.service_id]);
      await pms.request('POST', `/reservations/${String(appointment.reservation_code)}/charges`, {
        description: `Spa: ${String(service?.name ?? 'servicio')}`,
        amountCents: Number(service?.price_cents ?? 0)
      });
    }
    return row;
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/function-spaces', async (request, reply) => {
    const input = z
      .object({ name: z.string().min(1), capacity: z.coerce.number().int().min(1), dailyRateCents: z.coerce.number().int().min(0) })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO function_spaces (id, hotel_id, name, capacity, daily_rate_cents) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [id, request.params.hotelId, input.name, input.capacity, input.dailyRateCents]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/function-spaces', async (request) => {
    return cast(await db.query('SELECT * FROM function_spaces WHERE hotel_id = $1 ORDER BY capacity', [request.params.hotelId]));
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/event-leads', async (request, reply) => {
    const input = z
      .object({
        company: z.string().min(1),
        contactName: z.string().min(1),
        contactEmail: z.string().email().optional()
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO event_leads (id, hotel_id, company, contact_name, contact_email) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [id, request.params.hotelId, input.company, input.contactName, input.contactEmail ?? null]
    );
    reply.code(201);
    return row;
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/event-leads/:id/status', async (request) => {
    const input = z.object({ status: z.enum(['new', 'quoted', 'won', 'lost']) }).parse(request.body);
    const row = await db.queryOne('UPDATE event_leads SET status = $1 WHERE id = $2 RETURNING *', [input.status, request.params.id]);
    if (!row) throw NotFoundError(`lead ${request.params.id} not found`);
    return row;
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/event-bookings', async (request, reply) => {
    const input = z
      .object({
        leadId: z.string().uuid(),
        spaceId: z.string().uuid(),
        eventDate: isoDate,
        pax: z.coerce.number().int().min(1),
        menuCentsPerPax: z.coerce.number().int().min(0).default(0)
      })
      .parse(request.body);
    const space = await db.queryOne('SELECT * FROM function_spaces WHERE id = $1', [input.spaceId]);
    if (!space) throw NotFoundError(`function space ${input.spaceId} not found`);
    if (input.pax > Number(space.capacity)) throw ConflictError(`capacity exceeded (max ${String(space.capacity)})`);
    const overlap = await db.queryOne(
      "SELECT id FROM event_bookings WHERE space_id = $1 AND event_date = $2::date AND status IN ('option', 'confirmed')",
      [input.spaceId, input.eventDate]
    );
    if (overlap) throw ConflictError('space already booked that date');
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO event_bookings (id, hotel_id, lead_id, space_id, event_date, pax, menu_cents_per_pax)
       VALUES ($1, $2, $3, $4, $5::date, $6, $7) RETURNING *`,
      [id, request.params.hotelId, input.leadId, input.spaceId, input.eventDate, input.pax, input.menuCentsPerPax]
    );
    reply.code(201);
    return { ...row, totalCents: eventTotal(input.pax, input.menuCentsPerPax, Number(space.daily_rate_cents)) };
  });

  app.post<{ Params: { id: string } }>('/event-bookings/:id/confirm', async (request) => {
    const booking = await db.queryOne('SELECT * FROM event_bookings WHERE id = $1', [request.params.id]);
    if (!booking) throw NotFoundError(`event booking ${request.params.id} not found`);
    if (booking.status !== 'option') throw ConflictError(`booking is ${String(booking.status)}`);
    const row = await db.queryOne("UPDATE event_bookings SET status = 'confirmed' WHERE id = $1 RETURNING *", [request.params.id]);
    await db.query("UPDATE event_leads SET status = 'won' WHERE id = $1", [booking.lead_id]);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/event-bookings', async (request) => {
    const rows = await db.query(
      `SELECT b.*, s.name AS space_name, s.daily_rate_cents, l.company
       FROM event_bookings b
       JOIN function_spaces s ON s.id = b.space_id
       JOIN event_leads l ON l.id = b.lead_id
       WHERE b.hotel_id = $1 ORDER BY b.event_date`,
      [request.params.hotelId]
    );
    return cast<Record<string, unknown>>(rows).map((r) => ({
      ...r,
      totalCents: eventTotal(Number(r.pax), Number(r.menu_cents_per_pax), Number(r.daily_rate_cents))
    }));
  });
}
