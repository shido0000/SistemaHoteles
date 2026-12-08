import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, OutboxPoller, PmsClient, NotFoundError, type OutboxEventPayload, type QueryRow } from '@sistema/service-kit';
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

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/journeys', async (request, reply) => {
    const input = z
      .object({
        triggerType: z.enum(['pre_arrival_1d', 'post_checkout_1d']),
        templateCode: z.string().min(1),
        enabled: z.boolean().default(true)
      })
      .parse(request.body);
    const template = await db.queryOne('SELECT id FROM templates WHERE hotel_id = $1 AND code = $2 AND active', [
      request.params.hotelId,
      input.templateCode
    ]);
    if (!template) throw NotFoundError(`template ${input.templateCode} not found for hotel ${request.params.hotelId}`);
    const row = await db.queryOne(
      `INSERT INTO journeys (id, hotel_id, trigger_type, template_code, enabled)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (hotel_id, trigger_type) DO UPDATE SET template_code = EXCLUDED.template_code, enabled = EXCLUDED.enabled
       RETURNING id, hotel_id AS "hotelId", trigger_type AS "triggerType", template_code AS "templateCode", enabled`,
      [randomUUID(), request.params.hotelId, input.triggerType, input.templateCode, input.enabled]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/journeys', async (request) => {
    const rows = cast<QueryRow & { run_count: string }>(
      await db.query(
        `SELECT j.id, j.hotel_id AS "hotelId", j.trigger_type AS "triggerType", j.template_code AS "templateCode",
                j.enabled, j.created_at AS "createdAt",
                (SELECT COUNT(*) FROM journey_runs jr WHERE jr.journey_id = j.id) AS run_count
         FROM journeys j WHERE j.hotel_id = $1 ORDER BY j.trigger_type`,
        [request.params.hotelId]
      )
    );
    return rows.map((j) => ({ ...j, runCount: Number(j.run_count) }));
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/journeys/run', async (request) => {
    const input = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(request.body ?? {});
    const runDate = input.date ?? new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10);
    const journeys = await db.query('SELECT * FROM journeys WHERE hotel_id = $1 AND enabled', [request.params.hotelId]);
    const summary: Array<{ triggerType: string; templateCode: string; sent: number; skipped: number }> = [];
    for (const journey of cast<{ id: string; trigger_type: string; template_code: string }>(journeys)) {
      const isPreArrival = journey.trigger_type === 'pre_arrival_1d';
      const status = isPreArrival ? 'confirmed' : 'checked_out';
      const from = new Date(new Date(`${runDate}T00:00:00Z`).getTime() - 24 * 3600 * 1000).toISOString().slice(0, 10);
      const to = new Date(new Date(`${runDate}T00:00:00Z`).getTime() + 2 * 24 * 3600 * 1000).toISOString().slice(0, 10);
      const reservations = await pms
        .request<Array<Record<string, unknown>>>(
          'GET',
          `/hotels/${request.params.hotelId}/reservations?from=${from}&to=${to}&status=${status}`
        )
        .catch(() => []);
      const targets = reservations.filter((r) => (isPreArrival ? r.checkIn === runDate : r.checkOut === runDate));
      const template = await db.queryOne<{ channel: string; body: string; code: string }>(
        'SELECT * FROM templates WHERE hotel_id = $1 AND code = $2 AND active',
        [request.params.hotelId, journey.template_code]
      );
      let sent = 0;
      let skipped = 0;
      if (template) {
        for (const reservation of targets) {
          const code = String(reservation.code);
          const already = await db.queryOne('SELECT id FROM journey_runs WHERE journey_id = $1 AND reservation_code = $2', [
            journey.id,
            code
          ]);
          if (already) {
            skipped += 1;
            continue;
          }
          const guest = await pms
            .request<Record<string, unknown>>('GET', `/guests/${String(reservation.guestId)}`)
            .catch(() => null);
          const body = renderTemplate(template.body, {
            guestFirstName: String(guest?.firstName ?? guest?.first_name ?? ''),
            reservationCode: code,
            hotelId: request.params.hotelId
          });
          const to =
            template.channel === 'whatsapp' || template.channel === 'sms'
              ? String(guest?.phone ?? '')
              : String(guest?.email ?? '');
          const delivery = await deliverMessage(template.channel, to || null, body);
          await db.query(
            `INSERT INTO messages (id, hotel_id, reservation_code, guest_email, channel, template_code, body, status, trigger_source)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'journey')`,
            [randomUUID(), request.params.hotelId, code, guest?.email ?? null, template.channel, template.code, body, delivery.status]
          );
          await db.query('INSERT INTO journey_runs (id, journey_id, reservation_code, status) VALUES ($1, $2, $3, $4)', [
            randomUUID(),
            journey.id,
            code,
            delivery.status
          ]);
          sent += 1;
        }
      } else {
        skipped = targets.length;
      }
      summary.push({ triggerType: journey.trigger_type, templateCode: journey.template_code, sent, skipped });
    }
    return { runDate, journeys: summary };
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

  app.get<{ Querystring: unknown }>('/webhooks/whatsapp', async (request, reply) => {
    const query = z.object({ 'hub.mode': z.string(), 'hub.verify_token': z.string(), 'hub.challenge': z.string() }).parse(request.query);
    const expected = process.env.WHATSAPP_VERIFY_TOKEN;
    if (!expected || query['hub.verify_token'] !== expected) {
      reply.code(403);
      return { ok: false, reason: 'invalid verify token' };
    }
    reply.header('content-type', 'text/plain; charset=utf-8');
    return query['hub.challenge'];
  });

  app.post<{ Body: unknown }>('/webhooks/whatsapp', async (request, reply) => {
    const payload = z
      .object({
        entry: z
          .array(
            z.object({
              changes: z.array(
                z.object({
                  value: z.object({
                    metadata: z.object({ phone_number_id: z.string() }).passthrough(),
                    contacts: z
                      .array(z.object({ wa_id: z.string(), profile: z.object({ name: z.string().optional() }).optional() }).passthrough())
                      .optional(),
                    messages: z
                      .array(
                        z.object({
                          from: z.string(),
                          text: z.object({ body: z.string().min(1) }).optional(),
                          type: z.string().optional()
                        })
                      )
                      .optional()
                  })
                })
              )
            })
          )
          .default([])
      })
      .parse(request.body);
    const processed: string[] = [];
    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        for (const message of change.value.messages ?? []) {
          const body = message.text?.body;
          if (!body) continue;
          const phone = message.from;
          const guests = await pms
            .request<Array<Record<string, unknown>>>('GET', `/guests/search?q=${encodeURIComponent(phone)}`)
            .catch(() => []);
          const guest = guests[0] ?? null;
          let reservationCode = `wa-${phone}`;
          let hotelId: string | null = guest ? String(guest.hotelId) : null;
          if (guest) {
            const reservations = await pms
              .request<Array<Record<string, unknown>>>('GET', `/hotels/${String(guest.hotelId)}/reservations?status=checked_in`)
              .catch(() => []);
            const stay = reservations.find((r) => String(r.guestId) === String(guest.id)) ?? reservations[0];
            if (stay) reservationCode = String(stay.code);
          }
          await db.query(
            `INSERT INTO chat_messages (id, hotel_id, reservation_code, direction, body, author)
             VALUES ($1, $2::uuid, $3, 'guest_to_staff', $4, $5)`,
            [
              randomUUID(),
              hotelId ?? '00000000-0000-0000-0000-000000000000',
              reservationCode,
              body,
              guest ? `WhatsApp: ${String(guest.firstName)}` : `WhatsApp ${phone}`
            ]
          );
          processed.push(reservationCode);
        }
      }
    }
    reply.code(200);
    return { ok: true, processed };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/reports/schedule', async (request, reply) => {
    const input = z
      .object({
        reportType: z.enum(['night_audit']).default('night_audit'),
        hour: z.coerce.number().int().min(0).max(23).default(3),
        toEmail: z.string().email()
      })
      .parse(request.body ?? {});
    const row = await db.queryOne(
      'INSERT INTO scheduled_reports (id, hotel_id, report_type, hour, to_email) VALUES ($1, $2, $3, $4, $5) RETURNING id, hotel_id AS "hotelId", report_type AS "reportType", hour, to_email AS "toEmail", active, last_sent_at AS "lastSentAt"',
      [randomUUID(), request.params.hotelId, input.reportType, input.hour, input.toEmail]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/reports/schedule', async (request) => {
    return cast(
      await db.query(
        'SELECT id, hotel_id AS "hotelId", report_type AS "reportType", hour, to_email AS "toEmail", active, last_sent_at AS "lastSentAt" FROM scheduled_reports WHERE hotel_id = $1 ORDER BY created_at',
        [request.params.hotelId]
      )
    );
  });

  app.delete<{ Params: { id: string } }>('/reports/schedule/:id', async (request) => {
    const row = await db.queryOne('UPDATE scheduled_reports SET active = false WHERE id = $1 RETURNING id', [request.params.id]);
    if (!row) throw NotFoundError(`scheduled report ${request.params.id} not found`);
    return { ok: true };
  });

  poller.start();
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function runScheduledReports(db: Db, pms: PmsClient): Promise<number> {
  const hour = new Date().getUTCHours();
  const due = cast<{ id: string; hotel_id: string; report_type: string; to_email: string; last_sent_at: string | null }>(
    await db.query('SELECT * FROM scheduled_reports WHERE active AND hour = $1', [hour])
  );
  let sent = 0;
  for (const report of due) {
    const today = todayUtc();
    if (report.last_sent_at && new Date(report.last_sent_at).toISOString().slice(0, 10) >= today) continue;
    const summary = await pms
      .request<Record<string, unknown>>('GET', `/hotels/${report.hotel_id}/night-audit/${today}/report`)
      .catch(() => null);
    const lines = summary
      ? [
          `Informe diario ${today} (hotel ${report.hotel_id})`,
          `Llegadas: ${(summary.arrivals as unknown[] | undefined)?.length ?? 0}`,
          `Salidas: ${(summary.departures as unknown[] | undefined)?.length ?? 0}`,
          `No-shows: ${(summary.noShows as unknown[] | undefined)?.length ?? 0}`
        ].join('\n')
      : `Informe diario ${today}: sin night audit ejecutado para hotel ${report.hotel_id}.`;
    await db.query(
      `INSERT INTO messages (id, hotel_id, reservation_code, guest_email, channel, template_code, body, status, trigger_source)
       VALUES ($1, $2, NULL, $3, 'email', 'night_report', $4, 'sent', 'scheduled_report')`,
      [randomUUID(), report.hotel_id, report.to_email, lines]
    );
    await db.query('UPDATE scheduled_reports SET last_sent_at = now() WHERE id = $1', [report.id]);
    sent += 1;
  }
  return sent;
}
