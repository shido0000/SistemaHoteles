import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, OutboxPoller, PmsClient, NotFoundError, type OutboxEventPayload } from '@sistema/service-kit';
import { sendWhatsApp, sendTwilioSms, type ProviderSendResult } from './providers';

async function deliverMessage(channel: string, to: string | null, body: string): Promise<ProviderSendResult> {
  if (channel === 'whatsapp' && to) {
    try {
      return await sendWhatsApp(to, body);
    } catch {
      return { mode: 'mock', status: 'failed' };
    }
  }
  if (channel === 'sms' && to) {
    try {
      return await sendTwilioSms(to, body);
    } catch {
      return { mode: 'mock', status: 'failed' };
    }
  }
  return { mode: 'mock', status: 'sent' };
}

export function renderTemplate(body: string, vars: Record<string, string>): string {
  return body.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? '');
}

export function createMessagingEventHandlers(db: Db, pms: PmsClient): Record<string, (event: OutboxEventPayload) => Promise<void>> {
  async function triggerFromEvent(event: OutboxEventPayload, hotelId: string, reservationCode: string, guestId: string): Promise<void> {
    const templates = await db.query('SELECT * FROM templates WHERE hotel_id = $1 AND trigger_event = $2 AND active', [hotelId, event.type]);
    const guest = await pms.request<Record<string, unknown>>('GET', `/guests/${guestId}`).catch(() => null);
    const vars = {
      guestFirstName: String(guest?.first_name ?? ''),
      reservationCode,
      hotelId
    };
    for (const template of cast<{ channel: string; code: string; body: string }>(templates)) {
      await db.query(
        `INSERT INTO messages (id, hotel_id, reservation_code, guest_email, channel, template_code, body, status, trigger_source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'sent', $8)`,
        [
          randomUUID(), hotelId, reservationCode, guest?.email ?? null,
          template.channel, template.code, renderTemplate(template.body, vars), `event:${event.id}`
        ]
      );
    }
  }

  return {
    'reservation.created': async (event) => {
      const p = event.payload as { hotelId?: string; code?: string; guestId?: string };
      if (!p.hotelId || !p.code || !p.guestId) return;
      await triggerFromEvent(event, p.hotelId, p.code, p.guestId);
    },
    'reservation.checked_in': async (event) => {
      const p = event.payload as { hotelId?: string; code?: string; guestId?: string };
      if (!p.hotelId || !p.code || !p.guestId) return;
      await triggerFromEvent(event, p.hotelId, p.code, p.guestId);
    },
    'reservation.checked_out': async (event) => {
      const p = event.payload as { hotelId?: string; code?: string; guestId?: string };
      if (!p.hotelId || !p.code || !p.guestId) return;
      await triggerFromEvent(event, p.hotelId, p.code, p.guestId);
    }
  };
}

export async function registerRoutes(app: FastifyInstance, db: Db, pms: PmsClient, poller: OutboxPoller): Promise<void> {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/templates', async (request, reply) => {
    const input = z
      .object({
        code: z.string().min(1),
        channel: z.enum(['whatsapp', 'email', 'sms']),
        subject: z.string().optional(),
        body: z.string().min(1),
        triggerEvent: z
          .enum(['reservation.created', 'reservation.checked_in', 'reservation.checked_out', 'manual'])
          .default('manual')
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO templates (id, hotel_id, code, channel, subject, body, trigger_event)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (hotel_id, code) DO UPDATE SET channel = EXCLUDED.channel, subject = EXCLUDED.subject, body = EXCLUDED.body, trigger_event = EXCLUDED.trigger_event
       RETURNING *`,
      [id, request.params.hotelId, input.code, input.channel, input.subject ?? null, input.body, input.triggerEvent]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/templates', async (request) => {
    return cast(await db.query('SELECT * FROM templates WHERE hotel_id = $1 ORDER BY code', [request.params.hotelId]));
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/send', async (request, reply) => {
    const input = z.object({ templateCode: z.string().min(1) }).parse(request.body);
    const reservation = await pms.request<Record<string, unknown>>('GET', `/reservations/${request.params.code}`);
    const hotelId = String(reservation.hotelId);
    const guestId = String(reservation.guestId);
    const template = await db.queryOne<{ channel: string; body: string; code: string }>(
      'SELECT * FROM templates WHERE hotel_id = $1 AND code = $2 AND active',
      [hotelId, input.templateCode]
    );
    if (!template) throw NotFoundError(`template ${input.templateCode} not found`);
    const guest = await pms.request<Record<string, unknown>>('GET', `/guests/${guestId}`).catch(() => null);
    const body = renderTemplate(template.body, {
      guestFirstName: String(guest?.first_name ?? ''),
      reservationCode: request.params.code,
      hotelId
    });
    const to = template.channel === 'whatsapp' || template.channel === 'sms' ? String(guest?.phone ?? '') : String(guest?.email ?? '');
    const delivery = await deliverMessage(template.channel, to || null, body);
    const id = randomUUID();
    await db.query(
      `INSERT INTO messages (id, hotel_id, reservation_code, guest_email, channel, template_code, body, status, trigger_source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'manual')`,
      [id, hotelId, request.params.code, guest?.email ?? null, template.channel, template.code, body, delivery.status]
    );
    reply.code(201);
    return { id, channel: template.channel, body, to: guest?.email ?? null, deliveryMode: delivery.mode, status: delivery.status };
  });

  app.get<{ Params: { code: string } }>('/reservations/:code/messages', async (request) => {
    return cast(await db.query('SELECT * FROM messages WHERE reservation_code = $1 ORDER BY created_at', [request.params.code]));
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/messages', async (request) => {
    return cast(
      await db.query('SELECT * FROM messages WHERE hotel_id = $1 ORDER BY created_at DESC LIMIT 200', [request.params.hotelId])
    );
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/chat', async (request, reply) => {
    const input = z
      .object({
        body: z.string().min(1).max(2000),
        direction: z.enum(['guest_to_staff', 'staff_to_guest']).default('guest_to_staff'),
        author: z.string().optional()
      })
      .parse(request.body);
    const reservation = await pms.request<Record<string, unknown>>('GET', `/reservations/${request.params.code}`);
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO chat_messages (id, hotel_id, reservation_code, direction, body, author)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [id, reservation.hotelId, request.params.code, input.direction, input.body, input.author ?? null]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { code: string } }>('/reservations/:code/chat', async (request) => {
    return cast(
      await db.query('SELECT * FROM chat_messages WHERE reservation_code = $1 ORDER BY created_at LIMIT 200', [request.params.code])
    );
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/chat/unread', async (request) => {
    return cast(
      await db.query(
        `SELECT c.*, (SELECT COUNT(*) FROM chat_messages c2
                      WHERE c2.reservation_code = c.reservation_code AND c2.direction = 'guest_to_staff' AND c2.read_by_staff = false) AS unread
         FROM chat_messages c
         WHERE c.hotel_id = $1 AND c.created_at IN (
           SELECT MAX(created_at) FROM chat_messages WHERE hotel_id = $1 GROUP BY reservation_code
         )
         ORDER BY c.created_at DESC LIMIT 100`,
        [request.params.hotelId]
      )
    );
  });

  app.post<{ Params: { code: string } }>('/reservations/:code/chat/read', async (request) => {
    await db.query(
      "UPDATE chat_messages SET read_by_staff = true WHERE reservation_code = $1 AND direction = 'guest_to_staff'",
      [request.params.code]
    );
    return { ok: true };
  });

  poller.start();
}
