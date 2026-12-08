import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, ValidationError, type QueryRow } from '@sistema/service-kit';
import { PmsClient } from './pmsClient';
import { buildIcs, parseIcs } from './ical';
import { buildBookingXml } from './bookingXml';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

const channelInput = z.object({
  name: z.string().min(1),
  ota: z.enum(['booking_com', 'expedia', 'airbnb', 'gds', 'corporate']),
  commissionPct: z.coerce.number().min(0).max(100).default(0)
});

const listingInput = z.object({
  channelId: z.string().uuid(),
  hotelId: z.string().uuid(),
  roomTypeId: z.string().uuid(),
  externalCode: z.string().min(1)
});

const otaBookingInput = z.object({
  externalCode: z.string().min(1),
  hotelId: z.string().uuid(),
  roomTypeId: z.string().uuid(),
  checkIn: isoDate,
  checkOut: isoDate,
  adults: z.coerce.number().int().min(1).default(2),
  children: z.coerce.number().int().min(0).default(0),
  amountCents: z.coerce.number().int().min(0).optional(),
  guest: z.object({
    email: z.string().email(),
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    phone: z.string().optional(),
    language: z.string().default('en')
  })
});

interface Channel {
  id: string;
  name: string;
  ota: string;
  commission_pct: number | string | null;
  createdAt: string;
}

interface Listing {
  id: string;
  channelId: string;
  hotelId: string;
  roomTypeId: string;
  externalCode: string;
}

export function buildApp(pms: PmsClient, db: Db): FastifyInstance {
  const app = Fastify({ logger: false });

  app.addContentTypeParser(['text/calendar', 'text/plain'], { parseAs: 'string' }, (_req, body, done) => {
    done(null, body);
  });

  async function requireChannel(id: string): Promise<Channel> {
    const row = await db.queryOne('SELECT * FROM channels WHERE id = $1', [id]);
    if (!row) throw Object.assign(new Error(`channel ${id} not found`), { statusCode: 404, code: 'not_found' });
    return {
      id: String(row.id),
      name: String(row.name),
      ota: String(row.ota),
      commission_pct: (row.commission_pct as number | null) ?? 0,
      createdAt: String(row.created_at)
    };
  }

  async function channelListings(channelId: string): Promise<Listing[]> {
    return cast<Listing>(
      await db.query('SELECT id, channel_id AS "channelId", hotel_id AS "hotelId", room_type_id AS "roomTypeId", external_code AS "externalCode" FROM listings WHERE channel_id = $1 ORDER BY created_at', [channelId])
    );
  }

  app.get('/healthz', async () => {
    const row = await db.queryOne<{ count: string }>('SELECT COUNT(*) AS count FROM channels');
    return { status: 'ok', service: 'channel-manager', channels: Number(row?.count ?? 0) };
  });

  app.post<{ Body: unknown }>('/channels', async (request, reply) => {
    const input = channelInput.parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO channels (id, name, ota, commission_pct) VALUES ($1, $2, $3, $4) RETURNING id, name, ota, commission_pct AS "commissionPct", created_at AS "createdAt"',
      [id, input.name, input.ota, input.commissionPct]
    );
    return reply.code(201).send({ ...(row as Record<string, unknown>), commissionPct: input.commissionPct });
  });

  app.get('/channels', async () =>
    cast(await db.query('SELECT id, name, ota, commission_pct AS "commissionPct", created_at AS "createdAt" FROM channels ORDER BY created_at'))
  );

  app.patch<{ Params: { id: string }; Body: unknown }>('/channels/:id', async (request) => {
    const input = z.object({ commissionPct: z.coerce.number().min(0).max(100).optional() }).parse(request.body ?? {});
    const channel = await requireChannel(request.params.id);
    const row = await db.queryOne(
      'UPDATE channels SET commission_pct = COALESCE($2, commission_pct) WHERE id = $1 RETURNING id, name, ota, commission_pct AS "commissionPct"',
      [channel.id, input.commissionPct ?? null]
    );
    return { ...(row as Record<string, unknown>), commissionPct: input.commissionPct ?? Number(row?.commissionPct) };
  });

  app.post<{ Body: unknown }>('/listings', async (request, reply) => {
    const input = listingInput.parse(request.body);
    await requireChannel(input.channelId);
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO listings (id, channel_id, hotel_id, room_type_id, external_code) VALUES ($1, $2, $3, $4, $5) RETURNING id, channel_id AS "channelId", hotel_id AS "hotelId", room_type_id AS "roomTypeId", external_code AS "externalCode"',
      [id, input.channelId, input.hotelId, input.roomTypeId, input.externalCode]
    );
    return reply.code(201).send(row);
  });

  app.get('/listings', async () =>
    cast(
      await db.query(
        `SELECT l.channel_id AS "channelId", c.name, c.ota FROM listings l JOIN channels c ON c.id = l.channel_id ORDER BY l.created_at`
      )
    )
  );

  app.post<{ Params: { channelId: string }; Body: unknown }>('/webhooks/:channelId/bookings', async (request, reply) => {
    const channel = await requireChannel(request.params.channelId);
    const input = otaBookingInput.parse(request.body);

    const seen = await db.queryOne('SELECT external_code FROM processed_external_codes WHERE external_code = $1', [input.externalCode]);
    if (seen) {
      return reply.code(200).send({ status: 'duplicate_ignored', externalCode: input.externalCode });
    }

    const guest = await pms.request<{ id: string }>('POST', `/hotels/${input.hotelId}/guests`, {
      email: input.guest.email,
      firstName: input.guest.firstName,
      lastName: input.guest.lastName,
      phone: input.guest.phone ?? null,
      language: input.guest.language
    });

    const reservation = await pms.request<{ code: string }>('POST', `/hotels/${input.hotelId}/reservations`, {
      guestId: guest.id,
      roomTypeId: input.roomTypeId,
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      adults: input.adults,
      children: input.children,
      channel: channel.ota
    });

    await db.query('INSERT INTO processed_external_codes (external_code) VALUES ($1) ON CONFLICT DO NOTHING', [input.externalCode]);
    const amountCents = input.amountCents ?? 0;
    const commissionCents = Math.round((amountCents * Number(channel.commission_pct ?? 0)) / 100);
    await db.query(
      `INSERT INTO channel_bookings
         (id, channel_id, hotel_id, external_code, pms_code, check_in, check_out, amount_cents, commission_pct, commission_cents)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9, $10)
       ON CONFLICT (external_code) DO NOTHING`,
      [randomUUID(), channel.id, input.hotelId, input.externalCode, reservation.code, input.checkIn, input.checkOut, amountCents, channel.commission_pct ?? 0, commissionCents]
    );
    return reply.code(201).send({
      status: 'created',
      otaReference: input.externalCode,
      pmsReservationCode: reservation.code,
      channel: channel.name,
      commissionCents
    });
  });

  app.get<{ Params: { channelId: string }; Querystring: unknown }>('/channels/:channelId/commissions', async (request) => {
    const query = z.object({ from: isoDate, to: isoDate }).parse(request.query ?? {});
    const channel = await requireChannel(request.params.channelId);
    const rows = await db.query(
      `SELECT external_code, pms_code, check_in, check_out, amount_cents, commission_cents, settled_at, created_at
       FROM channel_bookings
       WHERE channel_id = $1 AND check_in >= $2::date AND check_in <= $3::date
       ORDER BY check_in`,
      [channel.id, query.from, query.to]
    );
    const bookings = cast<{ external_code: string; pms_code: string | null; check_in: string; check_out: string; amount_cents: number; commission_cents: number; settled_at: string | null; created_at: string }>(rows);
    const amountCents = bookings.reduce((acc, b) => acc + b.amount_cents, 0);
    const commissionCents = bookings.reduce((acc, b) => acc + b.commission_cents, 0);
    const unsettledCommissionCents = bookings.filter((b) => !b.settled_at).reduce((acc, b) => acc + b.commission_cents, 0);
    return {
      channelId: channel.id,
      channelName: channel.name,
      commissionPct: Number(channel.commission_pct ?? 0),
      bookings: bookings.map((b) => ({
        externalCode: b.external_code,
        pmsCode: b.pms_code,
        checkIn: b.check_in,
        checkOut: b.check_out,
        amountCents: b.amount_cents,
        commissionCents: b.commission_cents,
        settledAt: b.settled_at
      })),
      totals: { bookings: bookings.length, amountCents, commissionCents, unsettledCommissionCents }
    };
  });

  app.post<{ Params: { channelId: string }; Body: unknown }>('/channels/:channelId/commissions/settle', async (request) => {
    const input = z
      .object({ from: isoDate, to: isoDate })
      .parse(request.body ?? {});
    if (input.to < input.from) throw ValidationError('to must be on or after from');
    const channel = await requireChannel(request.params.channelId);
    const rows = await db.query(
      `UPDATE channel_bookings
       SET settled_at = now()
       WHERE channel_id = $1 AND settled_at IS NULL AND check_in >= $2::date AND check_in <= $3::date
       RETURNING commission_cents`,
      [channel.id, input.from, input.to]
    );
    const settled = cast<{ commission_cents: number }>(rows);
    return {
      channelId: channel.id,
      channelName: channel.name,
      settledCount: settled.length,
      settledCommissionCents: settled.reduce((acc, b) => acc + b.commission_cents, 0)
    };
  });

  app.get<{ Params: { channelId: string } }>('/channels/:channelId/ical.ics', async (request, reply) => {
    const channel = await requireChannel(request.params.channelId);
    const listings = await channelListings(channel.id);
    if (listings.length === 0) {
      return reply.code(404).send({ error: 'not_found', message: 'channel has no listings' });
    }
    const hotelId = listings[0].hotelId;
    const reservations = await pms.request<Array<Record<string, unknown>>>('GET', `/hotels/${hotelId}/reservations`);
    const guests = new Map<string, Record<string, unknown>>();
    const events: Array<{ uid: string; summary: string; checkIn: string; checkOut: string; guestName?: string; guestEmail?: string }> = [];
    for (const r of reservations) {
      if (['cancelled', 'pending'].includes(String(r.status))) continue;
      const guestId = String(r.guestId);
      if (!guests.has(guestId)) {
        guests.set(guestId, await pms.request<Record<string, unknown>>('GET', `/guests/${guestId}`).catch(() => ({})));
      }
      const guest = guests.get(guestId) ?? {};
      events.push({
        uid: `SH-${String(r.code)}@sistemahoteles`,
        summary: String(r.code),
        checkIn: String(r.checkIn),
        checkOut: String(r.checkOut),
        guestName: [guest.first_name, guest.last_name].filter(Boolean).join(' ') || undefined,
        guestEmail: guest.email ? String(guest.email) : undefined
      });
    }
    reply.header('content-type', 'text/calendar; charset=utf-8');
    return buildIcs(channel.name, events);
  });

  app.post<{ Params: { channelId: string }; Body: unknown }>('/channels/:channelId/ical/import', async (request, reply) => {
    const channel = await requireChannel(request.params.channelId);
    const listings = await channelListings(channel.id);
    if (listings.length === 0) {
      return reply.code(404).send({ error: 'not_found', message: 'channel has no listings' });
    }
    const listing = listings[0];
    const body = typeof request.body === 'string' ? request.body : '';
    const events = parseIcs(body);
    const created: string[] = [];
    const skipped: string[] = [];
    for (const event of events) {
      const seen = await db.queryOne('SELECT external_code FROM processed_external_codes WHERE external_code = $1', [event.uid]);
      if (seen) {
        skipped.push(event.uid);
        continue;
      }
      const email = event.guestEmail ?? `${event.uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 20) || 'icalguest'}@import.airbnb`;
      const guest = await pms.request<{ id: string }>('POST', `/hotels/${listing.hotelId}/guests`, {
        email,
        firstName: event.summary.split(' ')[0] ?? 'Airbnb',
        lastName: 'Guest',
        language: 'en'
      });
      const reservation = await pms.request<{ code: string }>('POST', `/hotels/${listing.hotelId}/reservations`, {
        guestId: guest.id,
        roomTypeId: listing.roomTypeId,
        checkIn: event.checkIn,
        checkOut: event.checkOut,
        adults: 2,
        children: 0,
        channel: 'airbnb'
      });
      await db.query('INSERT INTO processed_external_codes (external_code) VALUES ($1) ON CONFLICT DO NOTHING', [event.uid]);
      created.push(reservation.code);
    }
    reply.code(200);
    return { imported: created.length, created, skipped };
  });

  app.post<{ Params: { channelId: string }; Body: unknown }>('/channels/:channelId/push-rates', async (request, reply) => {
    const channel = await requireChannel(request.params.channelId);
    const input = z
      .object({
        hotelId: z.string().uuid(),
        roomTypeCode: z.string().min(1),
        lines: z
          .array(z.object({ date: isoDate, priceCents: z.coerce.number().int().min(0) }))
          .min(1)
          .max(365)
      })
      .parse(request.body);
    const pct = Number(channel.commission_pct);
    const sellFactor = 100 / Math.max(100 - pct, 1);
    for (const line of input.lines) {
      const sellPrice = Math.round(line.priceCents * sellFactor);
      await db.query(
        `INSERT INTO channel_rate_pushes (id, channel_id, hotel_id, room_type_code, stay_date, price_cents, sell_price_cents)
         VALUES ($1, $2, $3, $4, $5::date, $6, $7)
         ON CONFLICT (channel_id, room_type_code, stay_date)
         DO UPDATE SET price_cents = EXCLUDED.price_cents, sell_price_cents = EXCLUDED.sell_price_cents, pushed_at = now()`,
        [randomUUID(), channel.id, input.hotelId, input.roomTypeCode, line.date, line.priceCents, sellPrice]
      );
    }
    reply.code(201);
    return {
      pushed: input.lines.length,
      commissionPct: pct,
      sample: input.lines.length
        ? {
            date: input.lines[0].date,
            priceCents: input.lines[0].priceCents,
            sellPriceCents: Math.round(input.lines[0].priceCents * sellFactor)
          }
        : null
    };
  });

  app.get<{ Params: { channelId: string }; Querystring: unknown }>('/channels/:channelId/rate-pushes', async (request) => {
    const channel = await requireChannel(request.params.channelId);
    const query = z
      .object({ from: isoDate.optional(), to: isoDate.optional(), roomTypeCode: z.string().optional() })
      .parse(request.query ?? {});
    return cast(
      await db.query(
        `SELECT stay_date::text AS date, room_type_code AS "roomTypeCode", price_cents AS "priceCents",
                sell_price_cents AS "sellPriceCents", pushed_at AS "pushedAt"
         FROM channel_rate_pushes
         WHERE channel_id = $1
           AND ($2::date IS NULL OR stay_date >= $2::date)
           AND ($3::date IS NULL OR stay_date <= $3::date)
           AND ($4::text IS NULL OR room_type_code = $4)
         ORDER BY stay_date, room_type_code`,
        [channel.id, query.from ?? null, query.to ?? null, query.roomTypeCode ?? null]
      )
    );
  });

  app.post<{ Params: { channelId: string }; Body: unknown }>('/channels/:channelId/stop-sell', async (request, reply) => {
    const channel = await requireChannel(request.params.channelId);
    const input = z
      .object({
        roomTypeCode: z.string().min(1).default('*'),
        fromDate: isoDate,
        toDate: isoDate,
        action: z.enum(['close', 'open']).default('close')
      })
      .refine((v) => v.toDate >= v.fromDate, { message: 'toDate must be on or after fromDate' })
      .parse(request.body);
    if (input.action === 'close') {
      await db.query(
        `INSERT INTO channel_stop_sell (id, channel_id, room_type_code, from_date, to_date)
         VALUES ($1, $2, $3, $4::date, $5::date)`,
        [randomUUID(), channel.id, input.roomTypeCode, input.fromDate, input.toDate]
      );
    } else {
      await db.query(
        `UPDATE channel_stop_sell SET active = false
         WHERE channel_id = $1 AND room_type_code = $2 AND active
           AND from_date <= $4::date AND to_date >= $3::date`,
        [channel.id, input.roomTypeCode, input.fromDate, input.toDate]
      );
    }
    reply.code(201);
    return { channel: channel.ota, action: input.action, fromDate: input.fromDate, toDate: input.toDate, roomTypeCode: input.roomTypeCode };
  });

  app.get<{ Params: { channelId: string }; Querystring: unknown }>('/channels/:channelId/stop-sell', async (request) => {
    const channel = await requireChannel(request.params.channelId);
    const query = z
      .object({ from: isoDate.optional(), to: isoDate.optional() })
      .parse(request.query ?? {});
    return cast(
      await db.query(
        `SELECT id, room_type_code AS "roomTypeCode", from_date::text AS "fromDate", to_date::text AS "toDate", active
         FROM channel_stop_sell
         WHERE channel_id = $1
           AND ($2::date IS NULL OR to_date >= $2::date)
           AND ($3::date IS NULL OR from_date <= $3::date)
         ORDER BY from_date`,
        [channel.id, query.from ?? null, query.to ?? null]
      )
    );
  });

  app.get<{ Querystring: unknown }>('/parity', async (request) => {
    const query = z
      .object({ hotelId: z.string().uuid(), from: isoDate, to: isoDate, roomTypeCode: z.string().optional() })
      .refine((v) => v.to > v.from, { message: 'to must be after from' })
      .parse(request.query);
    const listings = cast<{ channel_id: string }>(
      await db.query('SELECT * FROM listings WHERE hotel_id = $1', [query.hotelId])
    );
    const violations: Array<{ channelId: string; channelName: string; date: string; roomTypeCode: string; directPriceCents: number; sellPriceCents: number; diffCents: number }> = [];
    const checked: number[] = [];
    for (const listing of listings) {
      const channel = await requireChannel(listing.channel_id);
      const pushes = cast<{ stay_date: string; room_type_code: string; sell_price_cents: number }>(
        await db.query(
          `SELECT to_char(stay_date, 'YYYY-MM-DD') AS stay_date, room_type_code, sell_price_cents
           FROM channel_rate_pushes
           WHERE channel_id = $1 AND hotel_id = $2 AND stay_date >= $3::date AND stay_date < $4::date
             AND ($5::text IS NULL OR room_type_code = $5)`,
          [channel.id, query.hotelId, query.from, query.to, query.roomTypeCode ?? null]
        )
      );
      if (pushes.length === 0) continue;
      let directPrices: Array<{ date: string; priceCents: number | null }> = [];
      try {
        const calendar = await pms.request<Array<Record<string, unknown>>>(
          'GET',
          `/hotels/${query.hotelId}/rate-calendar?from=${query.from}&to=${query.to}`
        );
        directPrices = calendar.map((r) => ({
          date: String(r.date ?? r.stay_date),
          priceCents: r.price_cents != null ? Number(r.price_cents) : r.priceCents != null ? Number(r.priceCents) : null
        }));
      } catch {
        directPrices = [];
      }
      const directByDate = new Map(directPrices.map((d) => [d.date, d.priceCents]));
      for (const push of pushes) {
        const direct = directByDate.get(push.stay_date) ?? null;
        checked.push(push.sell_price_cents);
        if (direct !== null && push.sell_price_cents < direct) {
          violations.push({
            channelId: channel.id,
            channelName: channel.name,
            date: push.stay_date,
            roomTypeCode: push.room_type_code,
            directPriceCents: direct,
            sellPriceCents: push.sell_price_cents,
            diffCents: push.sell_price_cents - direct
          });
        }
      }
    }
    return {
      hotelId: query.hotelId,
      from: query.from,
      to: query.to,
      ratesChecked: checked.length,
      violations: violations.sort((a, b) => a.diffCents - b.diffCents)
    };
  });

  app.post<{ Params: { channelId: string }; Body: unknown }>('/channels/:channelId/push-availability', async (request, reply) => {
    const channel = await requireChannel(request.params.channelId);
    const input = z
      .object({
        hotelId: z.string().uuid(),
        roomTypeId: z.string().uuid(),
        hotelCode: z.string().min(1),
        roomTypeCode: z.string().min(1),
        days: z
          .array(
            z.object({
              date: isoDate,
              available: z.coerce.number().int().min(0),
              priceCents: z.coerce.number().int().min(0).nullable().default(null),
              minStay: z.coerce.number().int().min(1).optional(),
              closed: z.boolean().default(false)
            })
          )
          .min(1)
      })
      .parse(request.body);
    const stopSellRows = cast<{ from_date: string; to_date: string }>(
      await db.query(
        `SELECT from_date::text AS from_date, to_date::text AS to_date
         FROM channel_stop_sell
         WHERE channel_id = $1 AND active AND room_type_code IN ($2, '*')`,
        [channel.id, input.roomTypeCode]
      )
    );
    const covered = (date: string): boolean =>
      stopSellRows.some((r) => date >= r.from_date && date <= r.to_date);
    const closedByStopSell = input.days.filter((d) => covered(d.date)).map((d) => d.date);
    const effectiveDays = input.days.map((d) => (covered(d.date) ? { ...d, available: 0, closed: true } : d));
    const xml = buildBookingXml(
      input.hotelCode,
      input.roomTypeCode,
      effectiveDays.map((d) => ({ ...d, roomTypeId: input.roomTypeId }))
    );
    const endpoint = process.env.BOOKING_XML_ENDPOINT;
    if (!endpoint) {
      return { mode: 'mock', channel: channel.ota, days: input.days.length, closedByStopSell, xmlBytes: Buffer.byteLength(xml) };
    }
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/xml; charset=utf-8' },
      body: xml
    });
    if (!res.ok) {
      return reply.code(502).send({ error: 'channel_error', message: `booking xml endpoint ${res.status}` });
    }
    return { mode: 'real', days: input.days.length, response: (await res.text()).slice(0, 300) };
  });

  app.setErrorHandler((error, request, reply) => {
    const err = error as Error & { statusCode?: number; code?: string };
    if (err.name === 'ZodError') {
      return reply.code(400).send({ error: 'validation_error', message: err.message });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: err.code ?? 'bad_request', message: err.message });
    }
    request.log.error(error);
    return reply.code(500).send({ error: 'internal_error', message: 'unexpected server error' });
  });

  return app;
}
