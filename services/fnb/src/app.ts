import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, PmsClient, ConflictError, NotFoundError, ValidationError } from '@sistema/service-kit';

export async function registerRoutes(app: FastifyInstance, db: Db, pms: PmsClient): Promise<void> {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/outlets', async (request, reply) => {
    const input = z
      .object({ name: z.string().min(1), type: z.enum(['restaurant', 'bar', 'room_service', 'minibar']).default('restaurant') })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne('INSERT INTO outlets (id, hotel_id, name, type) VALUES ($1, $2, $3, $4) RETURNING *', [
      id, request.params.hotelId, input.name, input.type
    ]);
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/outlets', async (request) => {
    return cast(await db.query('SELECT * FROM outlets WHERE hotel_id = $1 ORDER BY name', [request.params.hotelId]));
  });

  app.post<{ Body: unknown }>('/menu-items', async (request, reply) => {
    const input = z
      .object({ outletId: z.string().uuid(), name: z.string().min(1), priceCents: z.coerce.number().int().min(0) })
      .parse(request.body);
    const outlet = await db.queryOne('SELECT * FROM outlets WHERE id = $1', [input.outletId]);
    if (!outlet) throw NotFoundError(`outlet ${input.outletId} not found`);
    const id = randomUUID();
    const row = await db.queryOne('INSERT INTO menu_items (id, outlet_id, name, price_cents) VALUES ($1, $2, $3, $4) RETURNING *', [
      id, input.outletId, input.name, input.priceCents
    ]);
    reply.code(201);
    return row;
  });

  app.get<{ Params: { outletId: string } }>('/outlets/:outletId/menu', async (request) => {
    return cast(await db.query('SELECT * FROM menu_items WHERE outlet_id = $1 AND active ORDER BY name', [request.params.outletId]));
  });

  app.post<{ Body: unknown }>('/orders', async (request, reply) => {
    const input = z
      .object({
        hotelId: z.string().uuid(),
        outletId: z.string().uuid(),
        reservationCode: z.string().optional(),
        tableLabel: z.string().optional(),
        lines: z.array(z.object({ menuItemId: z.string().uuid(), qty: z.coerce.number().int().min(1) })).min(1)
      })
      .parse(request.body);
    const orderId = randomUUID();
    let total = 0;
    await db.query('BEGIN');
    try {
      await db.query('INSERT INTO orders (id, hotel_id, outlet_id, reservation_code, table_label) VALUES ($1, $2, $3, $4, $5)', [
        orderId, input.hotelId, input.outletId, input.reservationCode ?? null, input.tableLabel ?? null
      ]);
      for (const line of input.lines) {
        const item = await db.queryOne<{ id: string; name: string; price_cents: number }>(
          'SELECT * FROM menu_items WHERE id = $1 AND active',
          [line.menuItemId]
        );
        if (!item) throw NotFoundError(`menu item ${line.menuItemId} not found`);
        const lineTotal = item.price_cents * line.qty;
        total += lineTotal;
        await db.query('INSERT INTO order_lines (id, order_id, menu_item_id, name, qty, price_cents) VALUES ($1, $2, $3, $4, $5, $6)', [
          randomUUID(), orderId, item.id, item.name, line.qty, lineTotal
        ]);
      }
      await db.query('UPDATE orders SET total_cents = $1 WHERE id = $2', [total, orderId]);
      await db.query('COMMIT');
    } catch (err) {
      await db.query('ROLLBACK');
      throw err;
    }
    reply.code(201);
    return db.queryOne('SELECT * FROM orders WHERE id = $1', [orderId]);
  });

  app.get<{ Params: { id: string } }>('/orders/:id', async (request) => {
    const order = await db.queryOne('SELECT * FROM orders WHERE id = $1', [request.params.id]);
    if (!order) throw NotFoundError(`order ${request.params.id} not found`);
    const lines = await db.query('SELECT * FROM order_lines WHERE order_id = $1 ORDER BY created_at', [request.params.id]);
    return { ...order, lines: cast(lines) };
  });

  app.post<{ Params: { id: string } }>('/orders/:id/close', async (request) => {
    const order = await db.queryOne('SELECT * FROM orders WHERE id = $1', [request.params.id]);
    if (!order) throw NotFoundError(`order ${request.params.id} not found`);
    if (order.status !== 'open') throw ConflictError(`order is ${String(order.status)}`);
    const row = await db.queryOne("UPDATE orders SET status = 'closed', closed_at = now() WHERE id = $1 RETURNING *", [request.params.id]);
    if (order.reservation_code) {
      await pms.request('POST', `/reservations/${String(order.reservation_code)}/charges`, {
        description: `F&B ${String(order.table_label ?? order.id).slice(0, 40)}`,
        amountCents: order.total_cents as number
      });
    }
    return row;
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/recipes', async (request, reply) => {
    const input = z
      .object({
        name: z.string().min(1),
        outputPortions: z.coerce.number().int().min(1).default(1),
        ingredients: z.array(z.object({ ingredient: z.string().min(1), qty: z.coerce.number().min(0), unit: z.string().min(1) })).min(1)
      })
      .parse(request.body);
    const recipeId = randomUUID();
    await db.query('INSERT INTO recipes (id, hotel_id, name, output_portions) VALUES ($1, $2, $3, $4)', [
      recipeId, request.params.hotelId, input.name, input.outputPortions
    ]);
    for (const ing of input.ingredients) {
      await db.query('INSERT INTO recipe_ingredients (id, recipe_id, ingredient, qty, unit) VALUES ($1, $2, $3, $4, $5)', [
        randomUUID(), recipeId, ing.ingredient, ing.qty, ing.unit
      ]);
    }
    reply.code(201);
    return db.queryOne('SELECT * FROM recipes WHERE id = $1', [recipeId]);
  });

  app.get<{ Params: { id: string } }>('/recipes/:id/cost', async (request) => {
    const recipe = await db.queryOne('SELECT * FROM recipes WHERE id = $1', [request.params.id]);
    if (!recipe) throw NotFoundError(`recipe ${request.params.id} not found`);
    const ingredients = await db.query('SELECT * FROM recipe_ingredients WHERE recipe_id = $1', [request.params.id]);
    let total = 0;
    const detail = [];
    for (const ing of cast<{ ingredient: string; qty: number; unit: string }>(ingredients)) {
      const lastIn = await db.queryOne<{ unit_cost_cents: number }>(
        "SELECT unit_cost_cents FROM stock_movements WHERE ingredient = $1 AND type = 'in' AND unit_cost_cents IS NOT NULL ORDER BY created_at DESC LIMIT 1",
        [ing.ingredient]
      );
      const unitCost = lastIn?.unit_cost_cents ?? 0;
      total += unitCost * Number(ing.qty);
      detail.push({ ingredient: ing.ingredient, qty: ing.qty, unit: ing.unit, unitCostCents: unitCost });
    }
    return {
      recipeId: request.params.id,
      name: recipe.name,
      outputPortions: recipe.output_portions,
      totalCostCents: Math.round(total),
      costPerPortionCents: Math.round(total / Number(recipe.output_portions)),
      ingredients: detail
    };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/stock', async (request, reply) => {
    const input = z
      .object({
        ingredient: z.string().min(1),
        qty: z.coerce.number(),
        unit: z.string().min(1),
        type: z.enum(['in', 'out', 'waste']),
        unitCostCents: z.coerce.number().int().min(0).optional()
      })
      .parse(request.body);
    if (input.type !== 'in' && input.unitCostCents !== undefined) throw ValidationError('unitCostCents only applies to stock in');
    const id = randomUUID();
    await db.query('INSERT INTO stock_movements (id, hotel_id, ingredient, qty, unit, type, unit_cost_cents) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      id, request.params.hotelId, input.ingredient, input.qty, input.unit, input.type, input.unitCostCents ?? null
    ]);
    reply.code(201);
    return { id, ...input };
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/stock/levels', async (request) => {
    const rows = await db.query(
      `SELECT ingredient, unit,
              SUM(CASE WHEN type = 'in' THEN qty ELSE 0 END) AS in_qty,
              SUM(CASE WHEN type = 'out' THEN qty ELSE 0 END) AS out_qty,
              SUM(CASE WHEN type = 'waste' THEN qty ELSE 0 END) AS waste_qty
       FROM stock_movements WHERE hotel_id = $1
       GROUP BY ingredient, unit ORDER BY ingredient`,
      [request.params.hotelId]
    );
    return cast<{ ingredient: string; unit: string; in_qty: string; out_qty: string; waste_qty: string }>(rows).map((r) => {
      const inQty = Number(r.in_qty);
      const outQty = Number(r.out_qty);
      const wasteQty = Number(r.waste_qty);
      return { ingredient: r.ingredient, unit: r.unit, inQty, outQty, wasteQty, onHand: inQty - outQty - wasteQty };
    });
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/stock/par-levels', async (request, reply) => {
    const input = z
      .object({ lines: z.array(z.object({ ingredient: z.string().min(1), minQty: z.coerce.number().min(0) })).min(1).max(200) })
      .parse(request.body);
    for (const line of input.lines) {
      await db.query(
        `INSERT INTO stock_par_levels (id, hotel_id, ingredient, min_qty)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (hotel_id, ingredient) DO UPDATE SET min_qty = EXCLUDED.min_qty`,
        [randomUUID(), request.params.hotelId, line.ingredient, line.minQty]
      );
    }
    reply.code(201);
    return cast<{ ingredient: string; min_qty: string }>(
      await db.query('SELECT ingredient, min_qty FROM stock_par_levels WHERE hotel_id = $1 ORDER BY ingredient', [
        request.params.hotelId
      ])
    ).map((r) => ({ ingredient: r.ingredient, minQty: Number(r.min_qty) }));
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/stock/par-levels', async (request) => {
    return cast<{ ingredient: string; min_qty: string }>(
      await db.query('SELECT ingredient, min_qty FROM stock_par_levels WHERE hotel_id = $1 ORDER BY ingredient', [
        request.params.hotelId
      ])
    ).map((r) => ({ ingredient: r.ingredient, minQty: Number(r.min_qty) }));
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/stock/alerts', async (request) => {
    const levels = await db.query(
      `SELECT ingredient, unit,
              SUM(CASE WHEN type = 'in' THEN qty ELSE 0 END) - SUM(CASE WHEN type IN ('out', 'waste') THEN qty ELSE 0 END) AS on_hand
       FROM stock_movements WHERE hotel_id = $1
       GROUP BY ingredient, unit`,
      [request.params.hotelId]
    );
    const pars = await db.query('SELECT ingredient, min_qty FROM stock_par_levels WHERE hotel_id = $1', [
      request.params.hotelId
    ]);
    const parMap = new Map(cast<{ ingredient: string; min_qty: string }>(pars).map((p) => [p.ingredient, Number(p.min_qty)]));
    const levelMap = new Map(
      cast<{ ingredient: string; unit: string; on_hand: string }>(levels).map((l) => [l.ingredient, l])
    );
    const alerts: Array<{ ingredient: string; unit: string; onHand: number; minQty: number; shortfall: number }> = [];
    for (const [ingredient, minQty] of parMap) {
      const level = levelMap.get(ingredient);
      const onHand = level ? Number(level.on_hand) : 0;
      if (onHand < minQty) {
        alerts.push({
          ingredient,
          unit: level?.unit ?? 'ud',
          onHand,
          minQty,
          shortfall: minQty - onHand
        });
      }
    }
    alerts.sort((a, b) => b.shortfall - a.shortfall);
    return { alerts, checkedAt: new Date().toISOString() };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/suppliers', async (request, reply) => {
    const input = z
      .object({ name: z.string().min(1).max(120), taxId: z.string().max(32).optional(), email: z.string().email().optional() })
      .parse(request.body ?? {});
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO suppliers (id, hotel_id, name, tax_id, email) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [id, request.params.hotelId, input.name, input.taxId ?? null, input.email ?? null]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/suppliers', async (request) => {
    return cast(await db.query('SELECT * FROM suppliers WHERE hotel_id = $1 ORDER BY name', [request.params.hotelId]));
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/purchase-orders', async (request, reply) => {
    const input = z
      .object({
        supplierId: z.string().uuid(),
        lines: z
          .array(
            z.object({
              ingredient: z.string().min(1),
              qty: z.coerce.number().positive(),
              unit: z.string().min(1),
              unitCostCents: z.coerce.number().int().min(0).default(0)
            })
          )
          .min(1)
          .max(100)
      })
      .parse(request.body ?? {});
    const supplier = await db.queryOne('SELECT * FROM suppliers WHERE id = $1 AND hotel_id = $2', [
      input.supplierId,
      request.params.hotelId
    ]);
    if (!supplier) throw NotFoundError(`supplier ${input.supplierId} not found`);
    const total = input.lines.reduce((acc, l) => acc + Math.round(l.qty) * l.unitCostCents, 0);
    const result = await db.transaction(async (tx) => {
      const id = randomUUID();
      const po = await tx.queryOne(
        "INSERT INTO purchase_orders (id, hotel_id, supplier_id, status, total_cents) VALUES ($1, $2, $3, 'sent', $4) RETURNING *",
        [id, request.params.hotelId, input.supplierId, total]
      );
      for (const line of input.lines) {
        await tx.query('INSERT INTO purchase_order_lines (id, po_id, ingredient, qty, unit, unit_cost_cents) VALUES ($1, $2, $3, $4, $5, $6)', [
          randomUUID(), id, line.ingredient, line.qty, line.unit, line.unitCostCents
        ]);
      }
      return po;
    });
    reply.code(201);
    return { ...(result as Record<string, unknown>), lines: input.lines.length };
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/purchase-orders', async (request) => {
    return cast(
      await db.query(
        `SELECT po.*, s.name AS supplier_name,
                (SELECT COUNT(*) FROM purchase_order_lines l WHERE l.po_id = po.id) AS line_count
         FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
         WHERE po.hotel_id = $1 ORDER BY po.created_at DESC`,
        [request.params.hotelId]
      )
    );
  });

  app.get<{ Params: { id: string } }>('/purchase-orders/:id', async (request) => {
    const po = await db.queryOne(
      `SELECT po.*, s.name AS supplier_name FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id WHERE po.id = $1`,
      [request.params.id]
    );
    if (!po) throw NotFoundError(`purchase order ${request.params.id} not found`);
    const lines = await db.query('SELECT * FROM purchase_order_lines WHERE po_id = $1 ORDER BY ingredient', [request.params.id]);
    return { ...po, lines };
  });

  app.post<{ Params: { id: string } }>('/purchase-orders/:id/receive', async (request) => {
    const po = await db.queryOne('SELECT * FROM purchase_orders WHERE id = $1', [request.params.id]);
    if (!po) throw NotFoundError(`purchase order ${request.params.id} not found`);
    if (po.status === 'received') throw ConflictError('purchase order already received');
    if (po.status !== 'sent') throw ConflictError(`purchase order is ${String(po.status)}`);
    const lines = await db.query('SELECT * FROM purchase_order_lines WHERE po_id = $1', [request.params.id]);
    await db.transaction(async (tx) => {
      for (const line of cast<{ ingredient: string; qty: string; unit: string; unit_cost_cents: number }>(lines)) {
        await tx.query(
          "INSERT INTO stock_movements (id, hotel_id, ingredient, qty, unit, type, unit_cost_cents) VALUES ($1, $2, $3, $4, $5, 'in', $6)",
          [randomUUID(), po.hotel_id, line.ingredient, line.qty, line.unit, line.unit_cost_cents]
        );
      }
      await tx.query("UPDATE purchase_orders SET status = 'received', received_at = now() WHERE id = $1", [po.id]);
    });
    return { id: po.id, status: 'received', linesReceived: lines.length, totalCents: Number(po.total_cents) };
  });
}
