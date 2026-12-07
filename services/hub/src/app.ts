import { randomUUID, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { backoffSeconds, cast, Db, OutboxPoller, type OutboxEventPayload } from '@sistema/service-kit';

export const MAX_DELIVERY_ATTEMPTS = 5;

interface DeliveryRow {
  id: string;
  subscription_id: string;
  event_id: string | number;
  event_type: string;
  attempts: number;
  payload?: unknown;
  occurred_at?: string;
}

export async function attemptDelivery(db: Db, delivery: DeliveryRow): Promise<'delivered' | 'error' | 'failed'> {
  const sub = await db.queryOne<{ url: string }>('SELECT url FROM webhook_subscriptions WHERE id = $1', [
    delivery.subscription_id
  ]);
  if (!sub) return 'failed';
  let status: 'delivered' | 'error' | 'failed' = 'failed';
  let responseCode: number | null = null;
  try {
    const res = await fetch(sub.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: delivery.event_type,
        payload: delivery.payload ?? null,
        occurredAt: delivery.occurred_at ?? null
      }),
      signal: AbortSignal.timeout(5000)
    });
    responseCode = res.status;
    status = res.ok ? 'delivered' : 'error';
  } catch {
    status = 'failed';
  }
  const attempts = delivery.attempts + 1;
  const nextRetryAt =
    status !== 'delivered' && attempts < MAX_DELIVERY_ATTEMPTS
      ? new Date(Date.now() + backoffSeconds(attempts) * 1000).toISOString()
      : null;
  await db.query(
    'UPDATE delivery_log SET status = $1, response_code = $2, attempts = $3, next_retry_at = $4 WHERE id = $5',
    [status, responseCode, attempts, nextRetryAt, delivery.id]
  );
  return status;
}

export async function registerRoutes(app: FastifyInstance, db: Db, poller: OutboxPoller): Promise<void> {
  app.post<{ Body: unknown }>('/api-keys', async (request, reply) => {
    const input = z.object({ label: z.string().min(1) }).parse(request.body);
    const id = randomUUID();
    const key = `sk_${randomBytes(24).toString('hex')}`;
    const row = await db.queryOne('INSERT INTO api_keys (id, label, key) VALUES ($1, $2, $3) RETURNING id, label, key, active, created_at', [
      id, input.label, key
    ]);
    reply.code(201);
    return row;
  });

  app.get('/api-keys', async () =>
    cast(await db.query('SELECT id, label, active, created_at FROM api_keys ORDER BY created_at DESC'))
  );

  app.post<{ Body: unknown }>('/subscriptions', async (request, reply) => {
    const input = z
      .object({
        hotelId: z.string().uuid().optional(),
        url: z.string().url(),
        eventType: z.string().min(1)
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne('INSERT INTO webhook_subscriptions (id, hotel_id, url, event_type) VALUES ($1, $2, $3, $4) RETURNING *', [
      id, input.hotelId ?? null, input.url, input.eventType
    ]);
    reply.code(201);
    return row;
  });

  app.get('/subscriptions', async () => cast(await db.query('SELECT * FROM webhook_subscriptions ORDER BY created_at DESC')));

  app.get('/delivery-log', async () =>
    cast(await db.query('SELECT * FROM delivery_log ORDER BY created_at DESC LIMIT 100'))
  );

  app.post<{ Body: unknown }>('/deliveries/run', async (request) => {
    const processed = await poller.poll();
    const retries = await db.query(
      `SELECT d.* FROM delivery_log d
       JOIN webhook_subscriptions s ON s.id = d.subscription_id
       WHERE s.active AND d.status IN ('failed', 'error')
         AND d.attempts < $1
         AND (d.next_retry_at IS NULL OR d.next_retry_at <= now())
       ORDER BY d.created_at
       LIMIT 50`,
      [MAX_DELIVERY_ATTEMPTS]
    );
    const results: Array<{ id: string; status: string }> = [];
    for (const delivery of cast<DeliveryRow>(retries)) {
      const status = await attemptDelivery(db, delivery);
      results.push({ id: delivery.id, status });
    }
    return { processed, retried: results.length, results };
  });

  poller.start();
}

export function createHubEventHandlers(db: Db): Record<string, (event: OutboxEventPayload) => Promise<void>> {
  return {
    '*': async (event) => {
      const subscriptions = await db.query(
        "SELECT * FROM webhook_subscriptions WHERE active AND (event_type = $1 OR event_type = '*')",
        [event.type]
      );
      for (const sub of cast<{ id: string; url: string }>(subscriptions)) {
        const deliveryId = randomUUID();
        await db.query(
          'INSERT INTO delivery_log (id, subscription_id, event_id, event_type, status, attempts, payload, occurred_at) VALUES ($1, $2, $3, $4, $5, 0, $6, $7)',
          [deliveryId, sub.id, event.id, event.type, 'pending', JSON.stringify(event.payload ?? null), event.occurred_at ?? null]
        );
        await attemptDelivery(db, {
          id: deliveryId,
          subscription_id: sub.id,
          event_id: event.id,
          event_type: event.type,
          attempts: 0,
          payload: event.payload,
          occurred_at: event.occurred_at
        });
      }
    }
  };
}
