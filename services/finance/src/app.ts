import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ivaCents, ieetCents, huella, usaliSummary, nightsBetween, IVA_LODGING_PCT } from '@sistema/shared';
import { cast, Db, PmsClient, NotFoundError } from '@sistema/service-kit';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

function issuedAtIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function facturaeXml(invoice: Record<string, unknown>): string {
  const esc = (v: unknown) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<fe:Facturae xmlns:fe="http://www.facturae.gob.es/formato/3.2">',
    '  <fe:InvoiceHeader>',
    `    <fe:InvoiceNumber>${esc(invoice.number)}</fe:InvoiceNumber>`,
    `    <fe:IssueDate>${esc(issuedAtIso(invoice.issued_at).slice(0, 10))}</fe:IssueDate>`,
    '  </fe:InvoiceHeader>',
    '  <fe:Parts>',
    `    <fe:Seller NIF="${esc(invoice.issuer_nif)}"/>`,
    `    <fe:ReservationCode>${esc(invoice.reservation_code)}</fe:ReservationCode>`,
    '  </fe:Parts>',
    '  <fe:Taxes>',
    `    <fe:TaxableBase>${Number(invoice.base_cents) / 100}</fe:TaxableBase>`,
    `    <fe:TaxRate>${IVA_LODGING_PCT}</fe:TaxRate>`,
    `    <fe:TaxAmount>${Number(invoice.iva_cents) / 100}</fe:TaxAmount>`,
    `    <fe:IEET>${Number(invoice.ieet_cents) / 100}</fe:IEET>`,
    '  </fe:Taxes>',
    `  <fe:Total>${Number(invoice.total_cents) / 100}</fe:Total>`,
    `  <fe:HuellaVerifactu>${esc(invoice.huella)}</fe:HuellaVerifactu>`,
    '</fe:Facturae>'
  ].join('\n');
}

export async function registerRoutes(app: FastifyInstance, db: Db, pms: PmsClient): Promise<void> {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/journal', async (request, reply) => {
    const input = z
      .object({
        entryDate: isoDate,
        department: z.enum(['rooms', 'fnb', 'spa', 'events', 'other', 'undistributed']),
        concept: z.string().min(1),
        revenueCents: z.coerce.number().int().min(0).default(0),
        costCents: z.coerce.number().int().min(0).default(0)
      })
      .parse(request.body);
    const id = randomUUID();
    await db.query(
      'INSERT INTO journal_entries (id, hotel_id, entry_date, department, concept, revenue_cents, cost_cents) VALUES ($1, $2, $3::date, $4, $5, $6, $7)',
      [id, request.params.hotelId, input.entryDate, input.department, input.concept, input.revenueCents, input.costCents]
    );
    reply.code(201);
    return { id, ...input };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/pnl', async (request) => {
    const query = z.object({ from: isoDate, to: isoDate }).parse(request.query);
    const rows = await db.query(
      `SELECT department, SUM(revenue_cents) AS revenue_cents, SUM(cost_cents) AS cost_cents
       FROM journal_entries
       WHERE hotel_id = $1 AND entry_date >= $2::date AND entry_date <= $3::date
       GROUP BY department`,
      [request.params.hotelId, query.from, query.to]
    );
    const scheduleOf: Record<string, 'rooms' | 'f&b' | 'other_operated' | 'undistributed'> = {
      rooms: 'rooms',
      fnb: 'f&b',
      spa: 'other_operated',
      events: 'other_operated',
      other: 'other_operated',
      undistributed: 'undistributed'
    };
    const departments = cast<{ department: string; revenue_cents: string; cost_cents: string }>(rows).map((r) => ({
      schedule: scheduleOf[r.department] ?? 'other_operated',
      revenueCents: Number(r.revenue_cents),
      costCents: Number(r.cost_cents)
    }));
    return { hotelId: request.params.hotelId, from: query.from, to: query.to, ...usaliSummary(departments) };
  });

  app.post<{ Body: unknown }>('/invoices', async (request, reply) => {
    const input = z
      .object({
        reservationCode: z.string().min(1),
        issuerNif: z.string().regex(/^[A-Z0-9]{9}$/, 'expected Spanish NIF/CIF'),
        category: z.enum(['5', '4', '3', '2', '1', 'apartment', 'aparthotel', 'hostal']).default('4'),
        exemptGuests: z.coerce.number().int().min(0).default(0)
      })
      .parse(request.body);
    const reservation = await pms.request<Record<string, unknown>>('GET', `/reservations/${input.reservationCode}`);
    const detail = await pms.request<{ charges?: Array<{ amountCents: number }> }>('GET', `/reservations/${input.reservationCode}`);
    const extraCharges = (detail.charges ?? []).reduce((acc, c) => acc + c.amountCents, 0);
    const baseCents = Number(reservation.totalCents) + extraCharges;
    const iva = ivaCents(baseCents, IVA_LODGING_PCT);
    const nights = nightsBetween(String(reservation.checkIn), String(reservation.checkOut)).length;
    const guests = Number(reservation.adults) + Number(reservation.children);
    const ieet = ieetCents(input.category, nights, guests, input.exemptGuests);

    const last = await db.queryOne<{ huella: string }>('SELECT huella FROM invoices ORDER BY issued_at DESC LIMIT 1');
    const number = `F-${new Date().getFullYear()}-${randomUUID().slice(0, 8).toUpperCase()}`;
    const issuedAt = new Date().toISOString();
    const signature = huella(last?.huella ?? null, {
      id: number,
      issuerNif: input.issuerNif,
      issuedAt,
      baseCents
    });
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO invoices (id, hotel_id, reservation_code, number, issuer_nif, issued_at, base_cents, iva_cents, ieet_cents, total_cents, huella, prev_huella)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7, $8, $9, $10, $11, $12) RETURNING *`,
      [id, reservation.hotelId, input.reservationCode, number, input.issuerNif, issuedAt, baseCents, iva, ieet, baseCents + iva + ieet, signature, last?.huella ?? null]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { id: string } }>('/invoices/:id', async (request) => {
    const invoice = await db.queryOne('SELECT * FROM invoices WHERE id = $1', [request.params.id]);
    if (!invoice) throw NotFoundError(`invoice ${request.params.id} not found`);
    return invoice;
  });

  app.get<{ Params: { id: string } }>('/invoices/:id/facturae', async (request, reply) => {
    const invoice = await db.queryOne('SELECT * FROM invoices WHERE id = $1', [request.params.id]);
    if (!invoice) throw NotFoundError(`invoice ${request.params.id} not found`);
    reply.header('content-type', 'application/xml; charset=utf-8');
    return facturaeXml(invoice);
  });

  app.get<{ Params: { id: string } }>('/invoices/:id/verify', async (request) => {
    const invoice = await db.queryOne('SELECT * FROM invoices WHERE id = $1', [request.params.id]);
    if (!invoice) throw NotFoundError(`invoice ${request.params.id} not found`);
    const expected = huella(invoice.prev_huella === null ? null : String(invoice.prev_huella), {
      id: String(invoice.number),
      issuerNif: String(invoice.issuer_nif),
      issuedAt: issuedAtIso(invoice.issued_at),
      baseCents: Number(invoice.base_cents)
    });
    return { valid: expected === invoice.huella, huella: invoice.huella, prevHuella: invoice.prev_huella };
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/ieet/report', async (request) => {
    const rows = await db.query(
      `SELECT issued_at::date AS day, SUM(ieet_cents) AS ieet_cents, COUNT(*) AS invoices
       FROM invoices WHERE hotel_id = $1
       GROUP BY issued_at::date ORDER BY day`,
      [request.params.hotelId]
    );
    const total = rows.reduce((acc, r) => acc + Number((r as { ieet_cents: number }).ieet_cents), 0);
    return { hotelId: request.params.hotelId, totalIeetCents: total, byDay: cast(rows) };
  });
}
