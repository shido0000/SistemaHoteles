import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, type QueryRow } from '@sistema/service-kit';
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
      `SELECT external_code, pms_code, check_in, check_out, amount_cents, commission_cents, created_at
       FROM channel_bookings
       WHERE channel_id = $1 AND check_in >= $2::date AND check_in <= $3::date
       ORDER BY check_in`,
      [channel.id, query.from, query.to]
    );
    const bookings = cast<{ external_code: string; pms_code: string | null; check_in: string; check_out: string; amount_cents: number; commission_cents: number; created_at: string }>(rows);
    const amountCents = bookings.reduce((acc, b) => acc + b.amount_cents, 0);
    const commissionCents = bookings.reduce((acc, b) => acc + b.commission_cents, 0);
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
        commissionCents: b.commission_cents
      })),
      totals: { bookings: bookings.length, amountCents, commissionCents }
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
    const xml = buildBookingXml(
      input.hotelCode,
      input.roomTypeCode,
      input.days.map((d) => ({ ...d, roomTypeId: input.roomTypeId }))
    );
    const endpoint = process.env.BOOKING_XML_ENDPOINT;
    if (!endpoint) {
      return { mode: 'mock', channel: channel.ota, days: input.days.length, xmlBytes: Buffer.byteLength(xml) };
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
