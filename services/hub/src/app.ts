import { randomUUID, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, OutboxPoller, type OutboxEventPayload } from '@sistema/service-kit';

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
    return { processed };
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
        let status = 'failed';
        let responseCode: number | null = null;
        try {
          const res = await fetch(sub.url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ type: event.type, payload: event.payload, occurredAt: event.occurred_at }),
            signal: AbortSignal.timeout(5000)
          });
          responseCode = res.status;
          status = res.ok ? 'delivered' : 'error';
        } catch {
          status = 'failed';
        }
        await db.query('INSERT INTO delivery_log (id, subscription_id, event_id, event_type, status, response_code) VALUES ($1, $2, $3, $4, $5, $6)', [
          randomUUID(), sub.id, event.id, event.type, status, responseCode
        ]);
      }
    }
  };
}
