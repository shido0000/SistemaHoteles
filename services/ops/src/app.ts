import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, OutboxPoller, PmsClient, NotFoundError, ValidationError, type OutboxEventPayload } from '@sistema/service-kit';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export async function registerRoutes(app: FastifyInstance, db: Db, pms: PmsClient, poller: OutboxPoller): Promise<void> {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/attendants', async (request, reply) => {
    const input = z
      .object({ name: z.string().min(1), shift: z.enum(['morning', 'afternoon', 'night']).default('morning') })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne('INSERT INTO attendants (id, hotel_id, name, shift) VALUES ($1, $2, $3, $4) RETURNING *', [
      id, request.params.hotelId, input.name, input.shift
    ]);
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/attendants', async (request) => {
    return cast(await db.query('SELECT * FROM attendants WHERE hotel_id = $1 AND active ORDER BY name', [request.params.hotelId]));
  });

  app.get<{ Querystring: unknown }>('/tasks', async (request) => {
    const query = z
      .object({
        hotelId: z.string().uuid().optional(),
        status: z.enum(['pending', 'in_progress', 'done']).optional(),
        assigneeId: z.string().uuid().optional()
      })
      .parse(request.query);
    return cast(
      await db.query(
        `SELECT * FROM tasks
         WHERE ($1::uuid IS NULL OR hotel_id = $1)
           AND ($2::text IS NULL OR status = $2)
           AND ($3::uuid IS NULL OR assignee_id = $3)
         ORDER BY created_at DESC LIMIT 200`,
        [query.hotelId ?? null, query.status ?? null, query.assigneeId ?? null]
      )
    );
  });

  app.post<{ Body: unknown }>('/tasks', async (request, reply) => {
    const input = z
      .object({
        hotelId: z.string().uuid(),
        roomId: z.string().uuid().optional(),
        roomNumber: z.string().optional(),
        type: z.enum(['departure_clean', 'stayover', 'inspection', 'maintenance']),
        priority: z.enum(['low', 'normal', 'high']).default('normal'),
        notes: z.string().optional()
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO tasks (id, hotel_id, room_id, room_number, type, priority, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [id, input.hotelId, input.roomId ?? null, input.roomNumber ?? null, input.type, input.priority, input.notes ?? null]
    );
    reply.code(201);
    return row;
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/tasks/:id/assign', async (request) => {
    const input = z.object({ assigneeId: z.string().uuid() }).parse(request.body);
    const task = await db.queryOne('SELECT * FROM tasks WHERE id = $1', [request.params.id]);
    if (!task) throw NotFoundError(`task ${request.params.id} not found`);
    const row = await db.queryOne("UPDATE tasks SET assignee_id = $1, status = 'in_progress' WHERE id = $2 RETURNING *", [
      input.assigneeId, request.params.id
    ]);
    return row;
  });

  app.post<{ Params: { id: string } }>('/tasks/:id/complete', async (request) => {
    const task = await db.queryOne('SELECT * FROM tasks WHERE id = $1', [request.params.id]);
    if (!task) throw NotFoundError(`task ${request.params.id} not found`);
    if (task.status === 'done') throw ValidationError('task already done');
    const row = await db.queryOne("UPDATE tasks SET status = 'done', completed_at = now() WHERE id = $1 RETURNING *", [request.params.id]);
    if (task.type !== 'inspection' && task.room_id) {
      await pms.request('PATCH', `/rooms/${String(task.room_id)}/status`, { status: 'clean' });
    }
    return row;
  });

  app.get<{ Querystring: unknown }>('/work-orders', async (request) => {
    const query = z.object({ hotelId: z.string().uuid().optional(), status: z.string().optional() }).parse(request.query);
    return cast(
      await db.query(
        'SELECT * FROM work_orders WHERE ($1::uuid IS NULL OR hotel_id = $1) AND ($2::text IS NULL OR status = $2) ORDER BY created_at DESC LIMIT 200',
        [query.hotelId ?? null, query.status ?? null]
      )
    );
  });

  app.post<{ Body: unknown }>('/work-orders', async (request, reply) => {
    const input = z
      .object({
        hotelId: z.string().uuid(),
        roomId: z.string().uuid().optional(),
        assetId: z.string().uuid().optional(),
        area: z.string().min(1),
        title: z.string().min(1),
        description: z.string().optional(),
        priority: z.enum(['low', 'normal', 'high', 'critical']).default('normal')
      })
      .parse(request.body);
    if (input.assetId) {
      const asset = await db.queryOne('SELECT id, status FROM assets WHERE id = $1 AND hotel_id = $2', [input.assetId, input.hotelId]);
      if (!asset) throw NotFoundError(`asset ${input.assetId} not found`);
      if (asset.status !== 'active') throw ValidationError(`asset is ${String(asset.status)}`);
    }
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO work_orders (id, hotel_id, room_id, asset_id, area, title, description, priority)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [id, input.hotelId, input.roomId ?? null, input.assetId ?? null, input.area, input.title, input.description ?? null, input.priority]
    );
    reply.code(201);
    return row;
  });

  app.post<{ Params: { id: string } }>('/work-orders/:id/start', async (request) => {
    const row = await db.queryOne("UPDATE work_orders SET status = 'in_progress' WHERE id = $1 AND status = 'open' RETURNING *", [request.params.id]);
    if (!row) throw NotFoundError(`open work order ${request.params.id} not found`);
    return row;
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/work-orders/:id/complete', async (request) => {
    const input = z
      .object({ costCents: z.coerce.number().int().min(0).optional() })
      .parse(request.body ?? {});
    const row = await db.queryOne(
      "UPDATE work_orders SET status = 'done', completed_at = now(), cost_cents = COALESCE($2, cost_cents) WHERE id = $1 AND status IN ('open', 'in_progress') RETURNING *",
      [request.params.id, input.costCents ?? null]
    );
    if (!row) throw NotFoundError(`open work order ${request.params.id} not found`);
    return row;
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/assets', async (request, reply) => {
    const input = z
      .object({
        name: z.string().min(1).max(120),
        category: z.string().min(1).max(60),
        location: z.string().max(120).optional(),
        purchaseDate: isoDate.optional(),
        purchaseCostCents: z.coerce.number().int().min(0).optional(),
        warrantyUntil: isoDate.optional()
      })
      .parse(request.body ?? {});
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO assets (id, hotel_id, name, category, location, purchase_date, purchase_cost_cents, warranty_until)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8::date) RETURNING *`,
      [id, request.params.hotelId, input.name, input.category, input.location ?? null, input.purchaseDate ?? null, input.purchaseCostCents ?? null, input.warrantyUntil ?? null]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/assets', async (request) => {
    const query = z
      .object({ category: z.string().optional(), status: z.enum(['active', 'retired']).optional() })
      .parse(request.query ?? {});
    return cast(
      await db.query(
        'SELECT * FROM assets WHERE hotel_id = $1 AND ($2::text IS NULL OR category = $2) AND ($3::text IS NULL OR status = $3) ORDER BY name',
        [request.params.hotelId, query.category ?? null, query.status ?? null]
      )
    );
  });

  app.get<{ Params: { id: string } }>('/assets/:id', async (request) => {
    const asset = await db.queryOne('SELECT * FROM assets WHERE id = $1', [request.params.id]);
    if (!asset) throw NotFoundError(`asset ${request.params.id} not found`);
    const workOrders = await db.query('SELECT * FROM work_orders WHERE asset_id = $1 ORDER BY created_at DESC', [asset.id]);
    const maintenanceCost = cast<{ cost_cents: number | null }>(workOrders).reduce((acc, w) => acc + (w.cost_cents ?? 0), 0);
    return { ...asset, workOrders, maintenanceCostCents: maintenanceCost };
  });

  app.post<{ Params: { id: string } }>('/assets/:id/retire', async (request) => {
    const asset = await db.queryOne('SELECT * FROM assets WHERE id = $1', [request.params.id]);
    if (!asset) throw NotFoundError(`asset ${request.params.id} not found`);
    if (asset.status !== 'active') throw ValidationError(`asset is ${String(asset.status)}`);
    const row = await db.queryOne("UPDATE assets SET status = 'retired' WHERE id = $1 RETURNING *", [asset.id]);
    return row;
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/preventive-plans', async (request, reply) => {
    const input = z
      .object({
        asset: z.string().min(1),
        title: z.string().min(1),
        everyDays: z.coerce.number().int().min(1),
        nextDueAt: isoDate
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO preventive_plans (id, hotel_id, asset, title, every_days, next_due_at) VALUES ($1, $2, $3, $4, $5, $6::date) RETURNING *',
      [id, request.params.hotelId, input.asset, input.title, input.everyDays, input.nextDueAt]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/preventive-plans/due', async (request) => {
    return cast(
      await db.query('SELECT * FROM preventive_plans WHERE hotel_id = $1 AND next_due_at <= CURRENT_DATE ORDER BY next_due_at', [
        request.params.hotelId
      ])
    );
  });

  app.post<{ Params: { hotelId: string } }>('/hotels/:hotelId/preventive-plans/run', async (request) => {
    const due = cast<{ id: string; asset: string; title: string; every_days: number; next_due_at: string }>(
      await db.query('SELECT * FROM preventive_plans WHERE hotel_id = $1 AND next_due_at <= CURRENT_DATE ORDER BY next_due_at', [
        request.params.hotelId
      ])
    );
    const created: Array<Record<string, unknown>> = [];
    for (const plan of due) {
      const id = randomUUID();
      const row = await db.queryOne(
        `INSERT INTO work_orders (id, hotel_id, area, title, description, priority)
         VALUES ($1, $2, $3, $4, $5, 'normal') RETURNING *`,
        [id, request.params.hotelId, plan.asset, `Preventivo: ${plan.title}`, `Generado por plan ${plan.id}`]
      );
      if (row) created.push(row);
      await db.query(
        'UPDATE preventive_plans SET next_due_at = CURRENT_DATE + ($2 || \' days\')::interval WHERE id = $1',
        [plan.id, plan.every_days]
      );
    }
    return { workOrdersCreated: created.length, workOrders: created, plansRescheduled: due.length };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/housekeeping/productivity', async (request) => {
    const query = z
      .object({ from: isoDate, to: isoDate })
      .refine((v) => v.to > v.from, { message: 'to must be after from' })
      .parse(request.query ?? {});
    const rows = await db.query(
      `SELECT a.id AS attendant_id, a.name AS attendant_name, a.shift,
              COUNT(t.id) FILTER (WHERE t.status = 'done') AS completed_tasks,
              COALESCE(AVG(EXTRACT(EPOCH FROM (t.completed_at - t.created_at)) / 60) FILTER (WHERE t.status = 'done'), 0) AS avg_minutes,
              COUNT(t.id) FILTER (WHERE t.status IN ('open', 'in_progress')) AS pending_tasks
       FROM attendants a
       LEFT JOIN tasks t ON t.assignee_id = a.id
         AND (t.completed_at IS NULL
              OR (t.completed_at >= $2::timestamptz AND t.completed_at < ($3::date + INTERVAL '1 day')))
       WHERE a.hotel_id = $1 AND a.active
       GROUP BY a.id, a.name, a.shift
       ORDER BY completed_tasks DESC, a.name`,
      [request.params.hotelId, `${query.from}T00:00:00Z`, query.to]
    );
    return cast<{
      attendant_id: string;
      attendant_name: string;
      shift: string;
      completed_tasks: string;
      avg_minutes: string;
      pending_tasks: string;
    }>(rows).map((r) => ({
      attendantId: r.attendant_id,
      attendantName: r.attendant_name,
      shift: r.shift,
      completedTasks: Number(r.completed_tasks),
      avgMinutesPerTask: Number(Number(r.avg_minutes).toFixed(1)),
      pendingTasks: Number(r.pending_tasks)
    }));
  });

  app.post<{ Params: { hotelId: string } }>('/hotels/:hotelId/housekeeping/auto-assign', async (request) => {
    const attendants = cast<{ id: string; name: string }>(
      await db.query('SELECT id, name FROM attendants WHERE hotel_id = $1 AND active ORDER BY name', [
        request.params.hotelId
      ])
    );
    if (attendants.length === 0) throw ValidationError('no active attendants to assign tasks');
    const load = new Map<string, number>();
    for (const a of attendants) load.set(a.id, 0);
    const current = await db.query(
      "SELECT assignee_id, COUNT(*) AS n FROM tasks WHERE hotel_id = $1 AND status IN ('open', 'in_progress') AND assignee_id IS NOT NULL GROUP BY assignee_id",
      [request.params.hotelId]
    );
    for (const row of cast<{ assignee_id: string; n: string }>(current)) {
      if (load.has(row.assignee_id)) load.set(row.assignee_id, Number(row.n));
    }
    const pending = cast<{ id: string; priority: string }>(
      await db.query(
        "SELECT id, priority FROM tasks WHERE hotel_id = $1 AND assignee_id IS NULL AND status = 'pending' ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, created_at",
        [request.params.hotelId]
      )
    );
    const assignedNow = new Map<string, number>();
    for (const task of pending) {
      const target = attendants.reduce((best, a) => ((load.get(a.id) ?? 0) < (load.get(best.id) ?? 0) ? a : best), attendants[0]);
      await db.query("UPDATE tasks SET assignee_id = $1, status = 'in_progress' WHERE id = $2", [target.id, task.id]);
      load.set(target.id, (load.get(target.id) ?? 0) + 1);
      assignedNow.set(target.id, (assignedNow.get(target.id) ?? 0) + 1);
    }
    const byAttendant = attendants.map((a) => ({
      attendantId: a.id,
      attendantName: a.name,
      assignedNow: assignedNow.get(a.id) ?? 0,
      pendingTotal: load.get(a.id) ?? 0
    }));
    return { assigned: pending.length, attendants: attendants.length, byAttendant };
  });

  poller.start();
}

export function createOpsEventHandlers(db: Db, pms: PmsClient): Record<string, (event: OutboxEventPayload) => Promise<void>> {
  return {
    'reservation.checked_out': async (event) => {
      const payload = event.payload as { hotelId?: string; roomId?: string };
      if (!payload.hotelId || !payload.roomId) return;
      let roomNumber: string | null = null;
      try {
        const rooms = (await pms.request<Array<Record<string, unknown>>>('GET', `/hotels/${payload.hotelId}/rooms`)) ?? [];
        const room = rooms.find((r) => r.id === payload.roomId);
        roomNumber = room ? String(room.number) : null;
      } catch {
        roomNumber = null;
      }
      await db.query(
        `INSERT INTO tasks (id, hotel_id, room_id, room_number, type, priority, source_event)
         VALUES ($1, $2, $3, $4, 'departure_clean', 'high', $5)`,
        [randomUUID(), payload.hotelId, payload.roomId, roomNumber, `event:${event.id}`]
      );
    }
  };
}
