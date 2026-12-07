import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, PmsClient, ConflictError, NotFoundError } from '@sistema/service-kit';

interface IntentRow {
  id: string;
  reservation_code: string;
  hotel_id: string;
  amount_cents: number;
  currency: string;
  status: string;
  provider: string;
}

async function requireIntent(db: Db, id: string): Promise<IntentRow> {
  const intent = await db.queryOne<IntentRow>('SELECT * FROM payment_intents WHERE id = $1', [id]);
  if (!intent) throw NotFoundError(`payment intent ${id} not found`);
  return intent;
}

export async function registerRoutes(app: FastifyInstance, db: Db, pms: PmsClient): Promise<void> {
  app.post<{ Body: unknown }>('/intents', async (request, reply) => {
    const input = z
      .object({
        reservationCode: z.string().min(1),
        hotelId: z.string().uuid(),
        amountCents: z.coerce.number().int().min(1),
        currency: z.string().length(3).default('EUR')
      })
      .parse(request.body);
    const id = randomUUID();
    await db.query(
      `INSERT INTO payment_intents (id, reservation_code, hotel_id, amount_cents, currency) VALUES ($1, $2, $3, $4, $5)`,
      [id, input.reservationCode, input.hotelId, input.amountCents, input.currency]
    );
    reply.code(201);
    return requireIntent(db, id);
  });

  app.get<{ Params: { id: string } }>('/intents/:id', async (request) => {
    const intent = await requireIntent(db, request.params.id);
    const transactions = await db.query('SELECT * FROM payment_transactions WHERE intent_id = $1 ORDER BY created_at', [intent.id]);
    return { ...intent, transactions: cast(transactions) };
  });

  app.get<{ Params: { code: string } }>('/reservations/:code/intents', async (request) => {
    return cast(await db.query('SELECT * FROM payment_intents WHERE reservation_code = $1 ORDER BY created_at', [request.params.code]));
  });

  app.post<{ Params: { id: string } }>('/intents/:id/authorize', async (request) => {
    const intent = await requireIntent(db, request.params.id);
    if (intent.status !== 'requires_payment') throw ConflictError(`intent is ${intent.status}, not requires_payment`);
    await db.query('INSERT INTO payment_transactions (id, intent_id, type, amount_cents) VALUES ($1, $2, $3, $4)', [
      randomUUID(),
      intent.id,
      'authorize',
      intent.amount_cents
    ]);
    const row = await db.queryOne<IntentRow>("UPDATE payment_intents SET status = 'authorized' WHERE id = $1 RETURNING *", [intent.id]);
    return row;
  });

  app.post<{ Params: { id: string } }>('/intents/:id/capture', async (request, reply) => {
    const intent = await requireIntent(db, request.params.id);
    if (intent.status !== 'authorized') throw ConflictError(`intent is ${intent.status}, not authorized`);
    await db.query('INSERT INTO payment_transactions (id, intent_id, type, amount_cents) VALUES ($1, $2, $3, $4)', [
      randomUUID(),
      intent.id,
      'capture',
      intent.amount_cents
    ]);
    const row = await db.queryOne<IntentRow>("UPDATE payment_intents SET status = 'captured' WHERE id = $1 RETURNING *", [intent.id]);
    await pms.request('POST', `/reservations/${intent.reservation_code}/charges`, {
      description: `Pago con tarjeta (${intent.provider})`,
      amountCents: intent.amount_cents
    });
    reply.code(200);
    return row;
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/intents/:id/refund', async (request) => {
    const intent = await requireIntent(db, request.params.id);
    if (intent.status !== 'captured' && intent.status !== 'partially_refunded') {
      throw ConflictError(`intent is ${intent.status}, not captured`);
    }
    const input = z.object({ amountCents: z.coerce.number().int().min(1).optional() }).parse(request.body ?? {});
    const refunded = await db.queryOne<{ total: string }>(
      "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM payment_transactions WHERE intent_id = $1 AND type = 'refund'",
      [intent.id]
    );
    const alreadyRefunded = Number(refunded?.total ?? 0);
    const refundAmount = Math.min(input.amountCents ?? intent.amount_cents - alreadyRefunded, intent.amount_cents - alreadyRefunded);
    if (refundAmount <= 0) throw ConflictError('nothing left to refund');
    await db.query('INSERT INTO payment_transactions (id, intent_id, type, amount_cents) VALUES ($1, $2, $3, $4)', [
      randomUUID(),
      intent.id,
      'refund',
      refundAmount
    ]);
    const finalStatus = alreadyRefunded + refundAmount >= intent.amount_cents ? 'refunded' : 'partially_refunded';
    const row = await db.queryOne<IntentRow>('UPDATE payment_intents SET status = $1 WHERE id = $2 RETURNING *', [finalStatus, intent.id]);
    return { intent: row, refundedCents: refundAmount };
  });

  app.post<{ Body: unknown }>('/deposits', async (request, reply) => {
    const input = z
      .object({
        reservationCode: z.string().min(1),
        hotelId: z.string().uuid(),
        amountCents: z.coerce.number().int().min(1),
        method: z.enum(['card', 'transfer', 'ota_virtual_card']).default('card')
      })
      .parse(request.body);
    const intentId = randomUUID();
    await db.query(
      'INSERT INTO payment_intents (id, reservation_code, hotel_id, amount_cents) VALUES ($1, $2, $3, $4)',
      [intentId, input.reservationCode, input.hotelId, input.amountCents]
    );
    await db.query('INSERT INTO payment_transactions (id, intent_id, type, amount_cents) VALUES ($1, $2, $3, $4)', [
      randomUUID(), intentId, 'authorize', input.amountCents
    ]);
    await db.query("UPDATE payment_intents SET status = 'authorized' WHERE id = $1", [intentId]);
    await db.query('INSERT INTO payment_transactions (id, intent_id, type, amount_cents) VALUES ($1, $2, $3, $4)', [
      randomUUID(), intentId, 'capture', input.amountCents
    ]);
    await db.query("UPDATE payment_intents SET status = 'captured' WHERE id = $1", [intentId]);

    const depositId = randomUUID();
    const deposit = await db.queryOne(
      `INSERT INTO deposits (id, reservation_code, hotel_id, amount_cents, intent_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [depositId, input.reservationCode, input.hotelId, input.amountCents, intentId]
    );
    await pms.request('POST', `/reservations/${input.reservationCode}/payments`, {
      amountCents: input.amountCents,
      method: input.method,
      pspIntentId: intentId
    });
    reply.code(201);
    return deposit;
  });

  app.get<{ Params: { code: string } }>('/deposits/reservation/:code', async (request) => {
    return cast(await db.query('SELECT * FROM deposits WHERE reservation_code = $1 ORDER BY created_at', [request.params.code]));
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/deposits/:id/refund', async (request) => {
    const deposit = await db.queryOne('SELECT * FROM deposits WHERE id = $1', [request.params.id]);
    if (!deposit) throw NotFoundError(`deposit ${request.params.id} not found`);
    if (deposit.status === 'refunded') throw ConflictError('deposit already refunded');
    const remaining = Number(deposit.amount_cents) - Number(deposit.applied_cents);
    if (remaining <= 0) throw ConflictError('deposit fully applied, issue a rectification instead');
    const refundInput = z.object({ amountCents: z.coerce.number().int().min(1).optional() }).parse(request.body ?? {});
    const refundAmount = Math.min(refundInput.amountCents ?? remaining, remaining);
    await db.query('INSERT INTO payment_transactions (id, intent_id, type, amount_cents) VALUES ($1, $2, $3, $4)', [
      randomUUID(), deposit.intent_id, 'refund', refundAmount
    ]);
    const row = await db.queryOne(
      "UPDATE deposits SET status = CASE WHEN $2::int >= amount_cents - applied_cents THEN 'refunded' ELSE 'partially_refunded' END WHERE id = $1 RETURNING *",
      [deposit.id, refundAmount]
    );
    return { deposit: row, refundedCents: refundAmount };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/remittances', async (request, reply) => {
    const input = z
      .object({
        channel: z.string().min(1),
        periodFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        periodTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        grossCents: z.coerce.number().int().min(0),
        commissionPct: z.coerce.number().min(0).max(100).default(15)
      })
      .parse(request.body);
    const commissionCents = Math.round((input.grossCents * input.commissionPct) / 100);
    const id = randomUUID();
    await db.query(
      `INSERT INTO ota_remittances (id, hotel_id, channel, period_from, period_to, gross_cents, commission_cents, net_cents)
       VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8)`,
      [id, request.params.hotelId, input.channel, input.periodFrom, input.periodTo, input.grossCents, commissionCents, input.grossCents - commissionCents]
    );
    reply.code(201);
    return { id, commissionCents, netCents: input.grossCents - commissionCents };
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/remittances', async (request) => {
    return cast(await db.query('SELECT * FROM ota_remittances WHERE hotel_id = $1 ORDER BY period_from', [request.params.hotelId]));
  });
}
