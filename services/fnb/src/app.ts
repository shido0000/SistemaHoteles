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
}
