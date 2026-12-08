import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, PmsClient, ConflictError, NotFoundError } from '@sistema/service-kit';
import { redsysInitPayment, verifyRedsysNotification, decodeNotification, isApprovedResponse } from './redsys';
import { stripeCreatePaymentIntent, verifyStripeSignature } from './stripe';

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

export async function captureIntent(db: Db, pms: PmsClient, intent: IntentRow): Promise<IntentRow> {
  await db.query('INSERT INTO payment_transactions (id, intent_id, type, amount_cents) VALUES ($1, $2, $3, $4)', [
    randomUUID(),
    intent.id,
    'capture',
    intent.amount_cents
  ]);
  const row = await db.queryOne<IntentRow>("UPDATE payment_intents SET status = 'captured' WHERE id = $1 RETURNING *", [intent.id]);
  await pms.request('POST', `/reservations/${intent.reservation_code}/payments`, {
    description: `Pago con tarjeta (${intent.provider})`,
    amountCents: intent.amount_cents,
    pspIntentId: intent.id
  });
  return row as IntentRow;
}

export async function registerRoutes(app: FastifyInstance, db: Db, pms: PmsClient): Promise<void> {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, body);
  });

  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as unknown as { rawBody: string }).rawBody = body as string;
    try {
      done(null, JSON.parse(body as string));
    } catch (err) {
      (err as { statusCode: number }).statusCode = 400;
      done(err as Error, undefined);
    }
  });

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
    const row = await captureIntent(db, pms, intent);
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

  app.post<{ Body: unknown }>('/vault/cards', async (request, reply) => {
    const input = z
      .object({
        reservationCode: z.string().min(1),
        hotelId: z.string().uuid(),
        brand: z.string().min(1).max(20),
        last4: z.string().regex(/^\d{4}$/),
        expMonth: z.coerce.number().int().min(1).max(12),
        expYear: z.coerce.number().int().min(new Date().getFullYear()).max(2100),
        holder: z.string().max(120).optional()
      })
      .parse(request.body);
    const token = `tok_${randomUUID().replace(/-/g, '')}`;
    const row = await db.queryOne(
      'INSERT INTO vault_cards (id, hotel_id, reservation_code, token, brand, last4, exp_month, exp_year, holder) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, hotel_id AS "hotelId", reservation_code AS "reservationCode", token, brand, last4, exp_month AS "expMonth", exp_year AS "expYear", holder, status',
      [randomUUID(), input.hotelId, input.reservationCode, token, input.brand, input.last4, input.expMonth, input.expYear, input.holder ?? null]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { code: string } }>('/reservations/:code/vault-cards', async (request) => {
    return cast(
      await db.query(
        'SELECT id, hotel_id AS "hotelId", reservation_code AS "reservationCode", token, brand, last4, exp_month AS "expMonth", exp_year AS "expYear", holder, status FROM vault_cards WHERE reservation_code = $1 AND status = \'active\' ORDER BY created_at',
        [request.params.code]
      )
    );
  });

  app.post<{ Params: { token: string }; Body: unknown }>('/vault/cards/:token/authorize', async (request) => {
    const card = await db.queryOne<{ token: string; brand: string; last4: string; status: string; reservation_code: string; hotel_id: string }>('SELECT * FROM vault_cards WHERE token = $1', [request.params.token]);
    if (!card || card.status !== 'active') throw NotFoundError(`vault card ${request.params.token} not found`);
    const input = z.object({ amountCents: z.coerce.number().int().min(1) }).parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne<IntentRow>(
      "INSERT INTO payment_intents (id, reservation_code, hotel_id, amount_cents, status, provider) VALUES ($1, $2, $3, $4, 'authorized', 'vault') RETURNING *",
      [id, card.reservation_code, card.hotel_id, input.amountCents]
    );
    await db.query('INSERT INTO payment_transactions (id, intent_id, type, amount_cents) VALUES ($1, $2, $3, $4)', [
      randomUUID(),
      id,
      'authorize',
      input.amountCents
    ]);
    return { intent: row, card: { token: card.token, brand: card.brand, last4: card.last4 } };
  });

  app.delete<{ Params: { token: string } }>('/vault/cards/:token', async (request) => {
    const row = await db.queryOne(
      "UPDATE vault_cards SET status = 'removed' WHERE token = $1 AND status = 'active' RETURNING token",
      [request.params.token]
    );
    if (!row) throw NotFoundError(`vault card ${request.params.token} not found`);
    return { ok: true };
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
      description: 'Deposito',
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

  app.post<{ Params: { id: string }; Body: unknown }>('/intents/:id/redsys/init', async (request) => {
    const intent = await requireIntent(db, request.params.id);
    if (intent.status !== 'requires_payment') throw ConflictError(`intent is ${intent.status}, not requires_payment`);
    const input = z
      .object({
        merchantCode: z.string().min(1),
        terminal: z.string().min(1).default('1'),
        urlOk: z.string().url().optional(),
        urlKo: z.string().url().optional(),
        merchantUrl: z.string().url().optional()
      })
      .parse(request.body);
    const secretKey = process.env.REDSYS_SECRET_KEY;
    if (!secretKey) {
      throw ConflictError('REDSYS_SECRET_KEY no configurada: modo simulacion activo, configure el entorno para pagos reales');
    }
    const order = intent.id.replace(/-/g, '').slice(0, 12).toUpperCase();
    const form = redsysInitPayment(secretKey, {
      order,
      amountCents: intent.amount_cents,
      currency: intent.currency === 'EUR' ? '978' : intent.currency,
      merchantCode: input.merchantCode,
      terminal: input.terminal,
      transactionType: '0',
      urlOk: input.urlOk,
      urlKo: input.urlKo,
      notificationUrl: input.merchantUrl
    });
    await db.query("UPDATE payment_intents SET threeds = 'required', provider_ref = $2 WHERE id = $1", [intent.id, order]);
    return { formAction: 'https://sis.redsys.es/sis/realizePayment', form };
  });

  app.post('/webhooks/redsys', async (request, reply) => {
    const secretKey = process.env.REDSYS_SECRET_KEY;
    const raw = typeof request.body === 'string' ? request.body : '';
    const form = new URLSearchParams(raw);
    const merchantParameters = form.get('Ds_MerchantParameters') ?? '';
    const signature = (form.get('Ds_Signature') ?? '').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (!secretKey || !merchantParameters || !signature) {
      reply.code(400);
      return { ok: false, reason: 'missing notification fields or REDSYS_SECRET_KEY' };
    }
    if (!verifyRedsysNotification(secretKey, merchantParameters, signature)) {
      reply.code(400);
      return { ok: false, reason: 'invalid signature' };
    }
    const notification = decodeNotification(merchantParameters);
    const intent = await db.queryOne<IntentRow>('SELECT * FROM payment_intents WHERE provider_ref = $1', [notification.order]);
    if (!intent) {
      reply.code(200);
      return { ok: true, ignored: 'unknown order' };
    }
    if (intent.status === 'captured') {
      reply.code(200);
      return { ok: true, ignored: 'already captured' };
    }
    if (isApprovedResponse(notification.responseCode)) {
      if (intent.status === 'requires_payment') {
        await db.query('INSERT INTO payment_transactions (id, intent_id, type, amount_cents) VALUES ($1, $2, $3, $4)', [
          randomUUID(), intent.id, 'authorize', intent.amount_cents
        ]);
        await db.query("UPDATE payment_intents SET status = 'authorized' WHERE id = $1", [intent.id]);
      }
      await captureIntent(db, pms, await requireIntent(db, intent.id));
      reply.code(200);
      return { ok: true, captured: true };
    }
    await db.query("UPDATE payment_intents SET status = 'failed', provider_ref = $2 WHERE id = $1", [intent.id, String(notification.responseCode)]);
    reply.code(200);
    return { ok: true, captured: false, responseCode: notification.responseCode };
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/intents/:id/stripe/session', async (request) => {
    const intent = await requireIntent(db, request.params.id);
    if (intent.status !== 'requires_payment') throw ConflictError(`intent is ${intent.status}, not requires_payment`);
    const secretKey = process.env.STRIPE_SECRET_KEY;
    if (!secretKey) {
      throw ConflictError('STRIPE_SECRET_KEY no configurada: modo simulacion activo, configure el entorno para pagos reales');
    }
    const result = await stripeCreatePaymentIntent(secretKey, intent.amount_cents, intent.currency, {
      reservationCode: intent.reservation_code,
      hotelId: intent.hotel_id,
      localIntentId: intent.id
    });
    if ('error' in result) throw ConflictError(`stripe error: ${result.error}`);
    await db.query("UPDATE payment_intents SET provider_ref = $2, threeds = 'required' WHERE id = $1", [intent.id, result.intent.id]);
    return { stripeIntentId: result.intent.id, clientSecret: result.intent.client_secret, status: result.intent.status };
  });

  app.post('/webhooks/stripe', async (request, reply) => {
    const raw =
      typeof request.body === 'string'
        ? request.body
        : (request as unknown as { rawBody?: string }).rawBody ?? JSON.stringify(request.body ?? {});
    const signatureHeader = String(request.headers['stripe-signature'] ?? '');
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      reply.code(400);
      return { ok: false, reason: 'STRIPE_WEBHOOK_SECRET not configured' };
    }
    const verification = verifyStripeSignature(webhookSecret, raw, signatureHeader);
    if (!verification.valid) {
      reply.code(400);
      return { ok: false, reason: verification.reason };
    }
    const event = JSON.parse(raw) as { type?: string; data?: { object?: { id?: string } } };
    if (event.type !== 'payment_intent.succeeded' || !event.data?.object?.id) {
      reply.code(200);
      return { ok: true, ignored: event.type ?? 'unknown' };
    }
    const intent = await db.queryOne<IntentRow>('SELECT * FROM payment_intents WHERE provider_ref = $1', [event.data.object.id]);
    if (!intent || intent.status === 'captured') {
      reply.code(200);
      return { ok: true, ignored: 'unknown or already captured' };
    }
    if (intent.status === 'requires_payment') {
      await db.query('INSERT INTO payment_transactions (id, intent_id, type, amount_cents) VALUES ($1, $2, $3, $4)', [
        randomUUID(), intent.id, 'authorize', intent.amount_cents
      ]);
      await db.query("UPDATE payment_intents SET status = 'authorized' WHERE id = $1", [intent.id]);
    }
    await captureIntent(db, pms, await requireIntent(db, intent.id));
    reply.code(200);
    return { ok: true, captured: true };
  });
}
