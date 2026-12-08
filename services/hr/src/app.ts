import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, NotFoundError, ConflictError, ValidationError } from '@sistema/service-kit';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export async function registerRoutes(app: FastifyInstance, db: Db): Promise<void> {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/employees', async (request, reply) => {
    const input = z
      .object({
        name: z.string().min(1),
        role: z.enum(['recepcion', 'gobernantona', 'camarero', 'cocina', 'mantenimiento', 'direccion', 'animacion']),
        nif: z.string().regex(/^[0-9]{8}[A-Z]$/).optional()
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne('INSERT INTO employees (id, hotel_id, name, role, nif) VALUES ($1, $2, $3, $4, $5) RETURNING *', [
      id, request.params.hotelId, input.name, input.role, input.nif ?? null
    ]);
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/employees', async (request) => {
    return cast(await db.query('SELECT * FROM employees WHERE hotel_id = $1 AND active ORDER BY name', [request.params.hotelId]));
  });

  app.post<{ Body: unknown }>('/shifts', async (request, reply) => {
    const input = z
      .object({
        employeeId: z.string().uuid(),
        shiftDate: isoDate,
        startTime: z.string().regex(/^\d{2}:\d{2}$/),
        endTime: z.string().regex(/^\d{2}:\d{2}$/)
      })
      .parse(request.body);
    const employee = await db.queryOne('SELECT * FROM employees WHERE id = $1 AND active', [input.employeeId]);
    if (!employee) throw NotFoundError(`employee ${input.employeeId} not found`);
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO shifts (id, employee_id, shift_date, start_time, end_time) VALUES ($1, $2, $3::date, $4::time, $5::time) RETURNING *',
      [id, input.employeeId, input.shiftDate, input.startTime, input.endTime]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/shifts', async (request) => {
    const query = z.object({ from: isoDate.optional(), to: isoDate.optional() }).parse(request.query);
    return cast(
      await db.query(
        `SELECT s.*, e.name AS employee_name, e.role FROM shifts s JOIN employees e ON e.id = s.employee_id
         WHERE e.hotel_id = $1
           AND ($2::date IS NULL OR s.shift_date >= $2::date)
           AND ($3::date IS NULL OR s.shift_date <= $3::date)
         ORDER BY s.shift_date, s.start_time`,
        [request.params.hotelId, query.from ?? null, query.to ?? null]
      )
    );
  });

  app.post<{ Body: unknown }>('/clockins', async (request, reply) => {
    const input = z.object({ employeeId: z.string().uuid() }).parse(request.body);
    const employee = await db.queryOne('SELECT * FROM employees WHERE id = $1 AND active', [input.employeeId]);
    if (!employee) throw NotFoundError(`employee ${input.employeeId} not found`);
    const open = await db.queryOne('SELECT id FROM clockins WHERE employee_id = $1 AND clock_out IS NULL', [input.employeeId]);
    if (open) throw ConflictError('employee already clocked in');
    const id = randomUUID();
    const row = await db.queryOne('INSERT INTO clockins (id, employee_id) VALUES ($1, $2) RETURNING *', [id, input.employeeId]);
    reply.code(201);
    return row;
  });

  app.post<{ Body: unknown }>('/clockouts', async (request) => {
    const input = z.object({ employeeId: z.string().uuid() }).parse(request.body);
    const open = await db.queryOne('SELECT * FROM clockins WHERE employee_id = $1 AND clock_out IS NULL', [input.employeeId]);
    if (!open) throw NotFoundError('no open clock-in for employee');
    const row = await db.queryOne('UPDATE clockins SET clock_out = now() WHERE id = $1 RETURNING *', [open.id]);
    return row;
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/pto-requests', async (request, reply) => {
    const input = z
      .object({
        employeeId: z.string().uuid(),
        kind: z.enum(['vacation', 'sick', 'leave']),
        fromDate: isoDate,
        toDate: isoDate
      })
      .parse(request.body);
    if (input.toDate < input.fromDate) throw ValidationError('toDate must be on or after fromDate');
    const employee = await db.queryOne('SELECT * FROM employees WHERE id = $1 AND hotel_id = $2 AND active', [
      input.employeeId,
      request.params.hotelId
    ]);
    if (!employee) throw NotFoundError(`employee ${input.employeeId} not found`);
    const days = Math.round((Date.parse(`${input.toDate}T00:00:00Z`) - Date.parse(`${input.fromDate}T00:00:00Z`)) / 86400000) + 1;
    const row = await db.queryOne(
      `INSERT INTO pto_requests (id, hotel_id, employee_id, kind, from_date, to_date, days)
       VALUES ($1, $2, $3, $4, $5::date, $6::date, $7) RETURNING *`,
      [randomUUID(), request.params.hotelId, input.employeeId, input.kind, input.fromDate, input.toDate, days]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/pto-requests', async (request) => {
    const query = z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() }).parse(request.query);
    const conditions = ['p.hotel_id = $1'];
    const params: unknown[] = [request.params.hotelId];
    if (query.status) {
      params.push(query.status);
      conditions.push(`p.status = $${params.length}`);
    }
    return cast(
      await db.query(
        `SELECT p.*, e.name AS employee_name, e.role AS employee_role
         FROM pto_requests p JOIN employees e ON e.id = p.employee_id
         WHERE ${conditions.join(' AND ')} ORDER BY p.created_at DESC`,
        params
      )
    );
  });

  app.get<{ Params: { id: string } }>('/employees/:id/pto-balance', async (request) => {
    const employee = await db.queryOne('SELECT * FROM employees WHERE id = $1', [request.params.id]);
    if (!employee) throw NotFoundError(`employee ${request.params.id} not found`);
    const year = new Date().getUTCFullYear();
    const rows = await db.query(
      `SELECT kind, status, SUM(days) AS days
       FROM pto_requests
       WHERE employee_id = $1 AND status IN ('pending', 'approved') AND EXTRACT(YEAR FROM from_date) = $2
       GROUP BY kind, status`,
      [request.params.id, year]
    );
    let taken = 0;
    let pending = 0;
    for (const row of cast<{ kind: string; status: string; days: string }>(rows)) {
      if (row.kind !== 'vacation') continue;
      if (row.status === 'approved') taken += Number(row.days);
      else pending += Number(row.days);
    }
    const entitled = Number(employee.vacation_days ?? 23);
    return { employeeId: request.params.id, year, entitled, taken, pending, remaining: entitled - taken - pending };
  });

  app.post<{ Params: { id: string } }>('/pto-requests/:id/approve', async (request) => {
    const pto = await db.queryOne('SELECT * FROM pto_requests WHERE id = $1', [request.params.id]);
    if (!pto) throw NotFoundError(`pto request ${request.params.id} not found`);
    if (pto.status !== 'pending') throw ConflictError(`pto request is ${String(pto.status)}, not pending`);
    if (pto.kind === 'vacation') {
      const employee = await db.queryOne('SELECT vacation_days FROM employees WHERE id = $1', [pto.employee_id]);
      const entitled = Number(employee?.vacation_days ?? 23);
      const approvedRow = await db.queryOne<{ total: string }>(
        "SELECT COALESCE(SUM(days), 0) AS total FROM pto_requests WHERE employee_id = $1 AND kind = 'vacation' AND status = 'approved' AND EXTRACT(YEAR FROM from_date) = $2",
        [pto.employee_id, new Date().getUTCFullYear()]
      );
      const pendingRow = await db.queryOne<{ total: string }>(
        "SELECT COALESCE(SUM(days), 0) AS total FROM pto_requests WHERE employee_id = $1 AND kind = 'vacation' AND status = 'pending' AND id <> $2 AND EXTRACT(YEAR FROM from_date) = $3",
        [pto.employee_id, pto.id, new Date().getUTCFullYear()]
      );
      const committed = Number(approvedRow?.total ?? 0) + Number(pendingRow?.total ?? 0) + Number(pto.days);
      if (committed > entitled) {
        throw ConflictError(`vacation balance exceeded: ${committed} days requested/committed vs ${entitled} entitled`);
      }
    }
    const row = await db.queryOne("UPDATE pto_requests SET status = 'approved', decided_at = now() WHERE id = $1 RETURNING *", [
      pto.id
    ]);
    return row;
  });

  app.post<{ Params: { id: string } }>('/pto-requests/:id/reject', async (request) => {
    const pto = await db.queryOne('SELECT * FROM pto_requests WHERE id = $1', [request.params.id]);
    if (!pto) throw NotFoundError(`pto request ${request.params.id} not found`);
    if (pto.status !== 'pending') throw ConflictError(`pto request is ${String(pto.status)}, not pending`);
    const row = await db.queryOne("UPDATE pto_requests SET status = 'rejected', decided_at = now() WHERE id = $1 RETURNING *", [
      pto.id
    ]);
    return row;
  });

  app.get<{ Params: { id: string }; Querystring: unknown }>('/employees/:id/hours', async (request) => {
    const query = z.object({ from: isoDate, to: isoDate }).parse(request.query);
    const rows = await db.query(
      `SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (clock_out - clock_in)) / 3600), 0) AS hours
       FROM clockins WHERE employee_id = $1
       AND clock_out IS NOT NULL
       AND clock_in::date >= $2::date AND clock_in::date <= $3::date`,
      [request.params.id, query.from, query.to]
    );
    return { employeeId: request.params.id, from: query.from, to: query.to, hours: Number((rows[0] as { hours: string }).hours) };
  });
}
