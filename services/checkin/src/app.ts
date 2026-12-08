import { randomUUID, randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { buildSesXml, submitSes } from './ses';
import { cast, Db, PmsClient, ConflictError, NotFoundError } from '@sistema/service-kit';

export function buildSesPayload(input: {
  reservationCode: string;
  checkInDate: string;
  docType: string;
  docNumber: string;
  firstName: string;
  lastName: string;
  nationality: string;
  birthdate: string;
}): Record<string, unknown> {
  return {
    codigoEstablecimiento: input.reservationCode,
    fechaEntrada: input.checkInDate,
    viajero: {
      tipoDocumento: input.docType,
      numeroDocumento: input.docNumber,
      nombre: input.firstName,
      apellidos: input.lastName,
      nacionalidad: input.nationality,
      fechaNacimiento: input.birthdate
    }
  };
}

interface FolioReservation {
  code: string;
  hotelId: string;
  guestId: string;
  status: string;
  totalCents: number;
  currency: string;
  paymentsCents?: number;
  charges?: Array<{ amountCents: number }>;
}

interface GuestRecord {
  email?: string | null;
  first_name?: string;
  last_name?: string;
}

interface PaymentIntent {
  id: string;
  status: string;
}

async function folioBalance(pms: PmsClient, code: string): Promise<{ reservation: FolioReservation; balanceCents: number }> {
  const reservation = await pms.request<FolioReservation>('GET', `/reservations/${code}`);
  const chargesCents = (reservation.charges ?? []).reduce((acc, c) => acc + c.amountCents, 0);
  const balanceCents = reservation.totalCents + chargesCents - (reservation.paymentsCents ?? 0);
  return { reservation, balanceCents };
}

export async function registerRoutes(app: FastifyInstance, db: Db, pms: PmsClient, paymentsBaseUrl?: string): Promise<void> {
  app.post<{ Body: unknown }>('/checkins', async (request, reply) => {
    const input = z.object({ reservationCode: z.string().min(1) }).parse(request.body);
    const reservation = await pms.request<Record<string, unknown>>('GET', `/reservations/${input.reservationCode}`);
    const existing = await db.queryOne("SELECT * FROM online_checkins WHERE reservation_code = $1 AND status = 'pending'", [
      input.reservationCode
    ]);
    if (existing) return existing;
    const id = randomUUID();
    const token = randomUUID().replace(/-/g, '');
    const row = await db.queryOne(
      'INSERT INTO online_checkins (id, hotel_id, reservation_code, token) VALUES ($1, $2, $3, $4) RETURNING *',
      [id, reservation.hotelId, input.reservationCode, token]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { token: string } }>('/checkins/:token', async (request) => {
    const row = await db.queryOne('SELECT * FROM online_checkins WHERE token = $1', [request.params.token]);
    if (!row) throw NotFoundError(`check-in ${request.params.token} not found`);
    return row;
  });

  app.post<{ Params: { token: string }; Body: unknown }>('/checkins/:token/complete', async (request) => {
    const input = z
      .object({
        docType: z.enum(['dni', 'pasaporte', 'nie', 'otro']),
        docNumber: z.string().min(4),
        firstName: z.string().min(1),
        lastName: z.string().min(1),
        nationality: z.string().length(2),
        birthdate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        signatureData: z.string().max(150_000).startsWith('data:image/').optional()
      })
      .parse(request.body);
    const checkin = await db.queryOne('SELECT * FROM online_checkins WHERE token = $1', [request.params.token]);
    if (!checkin) throw NotFoundError(`check-in ${request.params.token} not found`);
    if (checkin.status === 'completed') throw ConflictError('check-in already completed');
    const reservation = await pms.request<Record<string, unknown>>('GET', `/reservations/${String(checkin.reservation_code)}`);
    const sesPayload = buildSesPayload({
      reservationCode: String(checkin.reservation_code),
      checkInDate: String(reservation.checkIn),
      docType: input.docType,
      docNumber: input.docNumber,
      firstName: input.firstName,
      lastName: input.lastName,
      nationality: input.nationality,
      birthdate: input.birthdate
    });
    const row = await db.queryOne(
      `UPDATE online_checkins
       SET status = 'completed', doc_type = $1, doc_number = $2, doc_first_name = $3, doc_last_name = $4,
           doc_nationality = $5, doc_birthdate = $6::date, ses_payload = $7::jsonb, ses_status = 'submitted', completed_at = now(),
           signature_data = $9::text, signed_at = CASE WHEN $9::text IS NULL THEN signed_at ELSE now() END
       WHERE id = $8 RETURNING *`,
      [input.docType, input.docNumber, input.firstName, input.lastName, input.nationality, input.birthdate, JSON.stringify(sesPayload), checkin.id, input.signatureData ?? null]
    );
    try {
      const xml = buildSesXml(
        {
          reservationCode: String(checkin.reservation_code),
          checkInDate: String(reservation.checkIn),
          docType: input.docType,
          docNumber: input.docNumber,
          firstName: input.firstName,
          lastName: input.lastName,
          nationality: input.nationality,
          birthdate: input.birthdate
        },
        process.env.SES_HOTEL_CODE ?? String(checkin.hotel_id)
      );
      const result = await submitSes(xml);
      await db.query('UPDATE online_checkins SET ses_receipt = $2, ses_mode = $3 WHERE id = $1', [checkin.id, result.receipt, result.mode]);
    } catch {
      await db.query("UPDATE online_checkins SET ses_status = 'error' WHERE id = $1", [checkin.id]);
    }
    await pms.request('POST', `/reservations/${String(checkin.reservation_code)}/check-in`, {});
    return row;
  });

  app.post<{ Params: { token: string } }>('/checkins/:token/ses/submit', async (request) => {
    const checkin = await db.queryOne('SELECT * FROM online_checkins WHERE token = $1', [request.params.token]);
    if (!checkin) throw NotFoundError(`check-in ${request.params.token} not found`);
    if (checkin.status !== 'completed') throw ConflictError('complete the check-in first');
    const xml = buildSesXml(
      {
        reservationCode: String(checkin.reservation_code),
        checkInDate: String(checkin.completed_at ?? new Date().toISOString()).slice(0, 10),
        docType: String(checkin.doc_type ?? 'otro'),
        docNumber: String(checkin.doc_number ?? ''),
        firstName: String(checkin.doc_first_name ?? ''),
        lastName: String(checkin.doc_last_name ?? ''),
        nationality: String(checkin.doc_nationality ?? 'ES'),
        birthdate: String(checkin.doc_birthdate ?? '1980-01-01')
      },
      process.env.SES_HOTEL_CODE ?? String(checkin.hotel_id)
    );
    const result = await submitSes(xml);
    const row = await db.queryOne(
      "UPDATE online_checkins SET ses_status = 'submitted', ses_receipt = $2, ses_mode = $3 WHERE id = $1 RETURNING id, reservation_code, ses_status, ses_receipt, ses_mode",
      [checkin.id, result.receipt, result.mode]
    );
    return { checkin: row, mode: result.mode };
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/travellers', async (request) => {
    return cast(
      await db.query(
        `SELECT reservation_code, doc_type, doc_number, doc_first_name, doc_last_name, doc_nationality, doc_birthdate, completed_at,
                (signature_data IS NOT NULL) AS has_signature
         FROM online_checkins WHERE hotel_id = $1 AND status = 'completed' ORDER BY completed_at DESC`,
        [request.params.hotelId]
      )
    );
  });

  app.post<{ Body: unknown }>('/mobile-keys', async (request, reply) => {
    const input = z.object({ reservationCode: z.string().min(1) }).parse(request.body);
    const reservation = await pms.request<Record<string, unknown>>('GET', `/reservations/${input.reservationCode}`);
    if (reservation.status !== 'checked_in') throw ConflictError('mobile key requires an active checked-in reservation');
    const id = randomUUID();
    const pin = String(randomInt(0, 1000000)).padStart(6, '0');
    const expiresAt = new Date(`${String(reservation.checkOut).slice(0, 10)}T12:00:00Z`).toISOString();
    const row = await db.queryOne(
      'INSERT INTO mobile_keys (id, hotel_id, reservation_code, pin, expires_at) VALUES ($1, $2, $3, $4, $5) RETURNING id, reservation_code, pin, expires_at, status',
      [id, reservation.hotelId, input.reservationCode, pin, expiresAt]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { code: string } }>('/reservations/:code/mobile-key', async (request) => {
    const row = await db.queryOne(
      'SELECT id, reservation_code, pin, expires_at, status FROM mobile_keys WHERE reservation_code = $1 ORDER BY created_at DESC LIMIT 1',
      [request.params.code]
    );
    if (!row) throw NotFoundError(`mobile key for reservation ${request.params.code} not found`);
    return row;
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/upsells', async (request, reply) => {
    const input = z
      .object({
        code: z.string().min(1),
        name: z.string().min(1),
        description: z.string().optional(),
        priceCents: z.coerce.number().int().min(1)
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO upsell_items (id, hotel_id, code, name, description, price_cents)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [id, request.params.hotelId, input.code, input.name, input.description ?? null, input.priceCents]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/upsells', async (request) => {
    return cast(await db.query('SELECT * FROM upsell_items WHERE hotel_id = $1 AND active ORDER BY price_cents', [request.params.hotelId]));
  });

  app.post<{ Params: { code: string; upsellId: string } }>('/reservations/:code/upsells/:upsellId/order', async (request, reply) => {
    const upsell = await db.queryOne('SELECT * FROM upsell_items WHERE id = $1 AND active', [request.params.upsellId]);
    if (!upsell) throw NotFoundError(`upsell ${request.params.upsellId} not found`);
    const reservation = await pms.request<Record<string, unknown>>('GET', `/reservations/${request.params.code}`);
    if (String(reservation.hotelId) !== String(upsell.hotel_id)) {
      throw ConflictError('upsell does not belong to the reservation hotel');
    }
    const id = randomUUID();
    const order = await db.queryOne(
      'INSERT INTO upsell_orders (id, hotel_id, reservation_code, upsell_id) VALUES ($1, $2, $3, $4) RETURNING *',
      [id, upsell.hotel_id, request.params.code, upsell.id]
    );
    await pms.request('POST', `/reservations/${request.params.code}/charges`, {
      description: `Upsell: ${String(upsell.name)}`,
      amountCents: upsell.price_cents
    });
    reply.code(201);
    return { order, chargedCents: upsell.price_cents };
  });

  app.post<{ Body: unknown }>('/ocr/document', async (request) => {
    const input = z.object({ imageBase64: z.string().min(64) }).parse(request.body);
    let recognize: ((image: Buffer) => Promise<{ data: { text: string } }>) | null = null;
    try {
      const mod = (await import('tesseract.js')) as { recognize: (image: Buffer) => Promise<{ data: { text: string } }> };
      recognize = mod.recognize;
    } catch {
      recognize = null;
    }
    if (!recognize) {
      return {
        available: false,
        message: 'OCR engine not available; enter traveller data manually',
        fields: null
      };
    }
    const buffer = Buffer.from(input.imageBase64, 'base64');
    const result = await recognize(buffer);
    const fields = parseMrz(result.data.text);
    return { available: true, rawTextPreview: result.data.text.slice(0, 500), fields };
  });

  app.get<{ Params: { code: string } }>('/reservations/:code/checkout-summary', async (request) => {
    const { reservation, balanceCents } = await folioBalance(pms, request.params.code);
    if (reservation.status !== 'checked_in') {
      throw ConflictError(`reservation ${request.params.code} is ${reservation.status}, not checked_in`);
    }
    const guest = await pms.request<GuestRecord>('GET', `/guests/${reservation.guestId}`).catch(() => ({}) as GuestRecord);
    return {
      code: reservation.code,
      hotelId: reservation.hotelId,
      guestName: [guest.first_name, guest.last_name].filter(Boolean).join(' ') || null,
      totalCents: reservation.totalCents,
      chargesCents: (reservation.charges ?? []).reduce((acc, c) => acc + c.amountCents, 0),
      paymentsCents: reservation.paymentsCents ?? 0,
      balanceCents,
      currency: reservation.currency
    };
  });

  app.post<{ Params: { code: string }; Body: unknown }>('/reservations/:code/self-checkout', async (request) => {
    const input = z.object({ email: z.string().email() }).parse(request.body ?? {});
    const { reservation, balanceCents } = await folioBalance(pms, request.params.code);
    if (reservation.status !== 'checked_in') {
      throw ConflictError(`reservation ${request.params.code} is ${reservation.status}, not checked_in`);
    }
    const guest = await pms.request<GuestRecord>('GET', `/guests/${reservation.guestId}`);
    if (!guest.email || guest.email.toLowerCase() !== input.email.toLowerCase()) {
      const err = new Error('email does not match the guest of this reservation') as Error & { statusCode?: number };
      err.statusCode = 403;
      throw err;
    }

    let paymentIntentId: string | null = null;
    let paidCents = 0;
    if (balanceCents > 0 && paymentsBaseUrl) {
      const intent = (await fetch(`${paymentsBaseUrl}/intents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          reservationCode: reservation.code,
          hotelId: reservation.hotelId,
          amountCents: balanceCents,
          currency: reservation.currency ?? 'EUR'
        })
      }).then((r) => (r.ok ? (r.json() as Promise<PaymentIntent>) : null))) as PaymentIntent | null;
      if (!intent) throw new Error('payment service unavailable');
      const authorized = await fetch(`${paymentsBaseUrl}/intents/${intent.id}/authorize`, { method: 'POST' });
      if (!authorized.ok) throw new Error('payment authorization failed');
      const captured = await fetch(`${paymentsBaseUrl}/intents/${intent.id}/capture`, { method: 'POST' });
      if (!captured.ok) throw new Error('payment capture failed');
      paymentIntentId = intent.id;
      paidCents = balanceCents;
    }

    await pms.request('POST', `/reservations/${reservation.code}/check-out`, {});
    return {
      code: reservation.code,
      status: 'checked_out',
      paidCents,
      balanceCents: 0,
      paymentIntentId
    };
  });
}

export function parseMrz(text: string): Record<string, string | null> | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, '').toUpperCase())
    .filter((l) => l.length >= 20 && /^[A-Z0-9<]+$/.test(l));
  if (lines.length < 2) return null;
  const l1 = lines[0];
  const l2 = lines[1];
  if (!l1.startsWith('P<')) return null;
  const names = l1.slice(5).split('<<').filter(Boolean);
  const clean = (v: string) => v.replace(/</g, ' ').trim();
  return {
    docType: 'pasaporte',
    firstName: clean(names[1] ?? ''),
    lastName: clean(names[0] ?? ''),
    docNumber: clean(l2.slice(0, 9).replace(/</g, '')),
    nationality: l2.slice(10, 13).replace(/</g, '') || null,
    birthdate: mrzDate(l2.slice(13, 19)),
    expiry: mrzDate(l2.slice(21, 27))
  };
}

function mrzDate(value: string): string | null {
  if (!/^\d{6}$/.test(value)) return null;
  const yy = Number(value.slice(0, 2));
  const year = yy > 50 ? 1900 + yy : 2000 + yy;
  return `${year}-${value.slice(2, 4)}-${value.slice(4, 6)}`;
}
