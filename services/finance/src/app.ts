import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ivaCents, ieetCents, huella, usaliSummary, nightsBetween, IVA_LODGING_PCT } from '@sistema/shared';
import { cast, Db, PmsClient, NotFoundError, ConflictError } from '@sistema/service-kit';
import { invoiceHtml } from './print';
import { buildVerifactuXml, sendVerifactu } from './verifactu';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

interface VerifactuRow {
  number: string;
  issuer_nif: string;
  issued_at: string | Date;
  base_cents: number | string;
  iva_cents: number | string;
  ieet_cents: number | string;
  total_cents: number | string;
  huella: string;
  prev_huella: string | null;
  kind: string;
  aeat_status: string;
}

async function nextInvoiceNumber(db: Db, hotelId: string, series: string, year: number): Promise<{ number: string; numberSeq: number }> {
  await db.query(
    'INSERT INTO invoice_series (id, hotel_id, code, next_number) VALUES ($1, $2, $3, 1) ON CONFLICT (hotel_id, code) DO NOTHING',
    [randomUUID(), hotelId, series]
  );
  const row = await db.queryOne<{ next_number: number }>(
    'UPDATE invoice_series SET next_number = next_number + 1 WHERE hotel_id = $1 AND code = $2 RETURNING next_number',
    [hotelId, series]
  );
  const seq = Number(row?.next_number ?? 1) - 1;
  return { number: `${series}-${year}-${String(seq).padStart(6, '0')}`, numberSeq: seq };
}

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

  const budgetLine = z.object({
    month: z.coerce.number().int().min(1).max(12),
    department: z.enum(['rooms', 'fnb', 'spa', 'events', 'other', 'undistributed']),
    revenueCents: z.coerce.number().int().min(0),
    costCents: z.coerce.number().int().min(0)
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/budgets', async (request, reply) => {
    const input = z
      .object({ year: z.coerce.number().int().min(2000).max(2100), lines: z.array(budgetLine).min(1).max(200) })
      .parse(request.body ?? {});
    for (const line of input.lines) {
      await db.query(
        `INSERT INTO budgets (id, hotel_id, year, month, department, revenue_cents, cost_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (hotel_id, year, month, department)
         DO UPDATE SET revenue_cents = EXCLUDED.revenue_cents, cost_cents = EXCLUDED.cost_cents`,
        [randomUUID(), request.params.hotelId, input.year, line.month, line.department, line.revenueCents, line.costCents]
      );
    }
    reply.code(201);
    return { year: input.year, lines: input.lines.length };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/budgets', async (request) => {
    const query = z.object({ year: z.coerce.number().int().min(2000).max(2100) }).parse(request.query ?? {});
    const rows = await db.query(
      'SELECT year, month, department, revenue_cents, cost_cents FROM budgets WHERE hotel_id = $1 AND year = $2 ORDER BY month, department',
      [request.params.hotelId, query.year]
    );
    return cast<{ year: number; month: number; department: string; revenue_cents: number; cost_cents: number }>(rows).map((r) => ({
      year: r.year,
      month: r.month,
      department: r.department,
      revenueCents: r.revenue_cents,
      costCents: r.cost_cents
    }));
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/budget-vs-actual', async (request) => {
    const query = z.object({ year: z.coerce.number().int().min(2000).max(2100) }).parse(request.query ?? {});
    const budgetRows = await db.query(
      'SELECT month, department, revenue_cents, cost_cents FROM budgets WHERE hotel_id = $1 AND year = $2',
      [request.params.hotelId, query.year]
    );
    const actualRows = await db.query(
      `SELECT EXTRACT(MONTH FROM entry_date)::int AS month, department,
              SUM(revenue_cents) AS revenue_cents, SUM(cost_cents) AS cost_cents
       FROM journal_entries
       WHERE hotel_id = $1 AND EXTRACT(YEAR FROM entry_date)::int = $2
       GROUP BY 1, 2`,
      [request.params.hotelId, query.year]
    );
    const actual = new Map<string, { revenue: number; cost: number }>();
    for (const r of cast<{ month: number; department: string; revenue_cents: string; cost_cents: string }>(actualRows)) {
      actual.set(`${r.month}:${r.department}`, { revenue: Number(r.revenue_cents), cost: Number(r.cost_cents) });
    }
    const months = cast<{ month: number; department: string; revenue_cents: number; cost_cents: number }>(budgetRows).map((b) => {
      const a = actual.get(`${b.month}:${b.department}`) ?? { revenue: 0, cost: 0 };
      return {
        month: b.month,
        department: b.department,
        budgetRevenueCents: b.revenue_cents,
        budgetCostCents: b.cost_cents,
        actualRevenueCents: a.revenue,
        actualCostCents: a.cost,
        revenueVarianceCents: a.revenue - b.revenue_cents,
        costVarianceCents: a.cost - b.cost_cents
      };
    });
    const totals = months.reduce(
      (acc, m) => ({
        budgetRevenueCents: acc.budgetRevenueCents + m.budgetRevenueCents,
        budgetCostCents: acc.budgetCostCents + m.budgetCostCents,
        actualRevenueCents: acc.actualRevenueCents + m.actualRevenueCents,
        actualCostCents: acc.actualCostCents + m.actualCostCents
      }),
      { budgetRevenueCents: 0, budgetCostCents: 0, actualRevenueCents: 0, actualCostCents: 0 }
    );
    return { hotelId: request.params.hotelId, year: query.year, months, totals };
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

  function quarterRange(year: number, quarter: number): { from: string; toExclusive: string } {
    const startMonth = (quarter - 1) * 3 + 1;
    const from = `${year}-${String(startMonth).padStart(2, '0')}-01`;
    const endMonth = startMonth + 3;
    const endYear = endMonth > 12 ? year + 1 : year;
    const normMonth = ((endMonth - 1) % 12) + 1;
    const toExclusive = `${endYear}-${String(normMonth).padStart(2, '0')}-01`;
    return { from, toExclusive };
  }

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/iva/303', async (request) => {
    const query = z
      .object({ year: z.coerce.number().int().min(2000).max(2100), quarter: z.coerce.number().int().min(1).max(4) })
      .parse(request.query);
    const { from, toExclusive } = quarterRange(query.year, query.quarter);
    const rows = await db.query(
      `SELECT kind, series, number, reservation_code, issued_at, base_cents, iva_cents, ieet_cents, total_cents
       FROM invoices
       WHERE hotel_id = $1 AND status IN ('issued', 'rectified')
         AND issued_at >= $2::timestamptz AND issued_at < $3::timestamptz
       ORDER BY issued_at`,
      [request.params.hotelId, from, toExclusive]
    );
    const list = cast<{
      kind: string;
      series: string;
      number: string;
      reservation_code: string;
      base_cents: number | string;
      iva_cents: number | string;
      ieet_cents: number | string;
      total_cents: number | string;
    }>(rows);
    let baseCents = 0;
    let ivaCentsTotal = 0;
    let ieetWithheldCents = 0;
    let invoiceCount = 0;
    let rectificationCount = 0;
    const seriesMap = new Map<string, { baseCents: number; ivaCents: number; totalCents: number; count: number }>();
    for (const inv of list) {
      const base = Number(inv.base_cents);
      const iva = Number(inv.iva_cents);
      const total = Number(inv.total_cents);
      baseCents += base;
      ivaCentsTotal += iva;
      ieetWithheldCents += Number(inv.ieet_cents);
      if (inv.kind === 'rectification') rectificationCount += 1;
      else invoiceCount += 1;
      const agg = seriesMap.get(inv.series) ?? { baseCents: 0, ivaCents: 0, totalCents: 0, count: 0 };
      agg.baseCents += base;
      agg.ivaCents += iva;
      agg.totalCents += total;
      agg.count += 1;
      seriesMap.set(inv.series, agg);
    }
    return {
      hotelId: request.params.hotelId,
      model: '303',
      year: query.year,
      quarter: query.quarter,
      period: { from, to: toExclusive },
      casilla01BaseCents: baseCents,
      casilla03CuotaCents: ivaCentsTotal,
      totalResultadoCents: baseCents + ivaCentsTotal,
      invoiceCount,
      rectificationCount,
      ieetWithheldCents,
      modelo216Note: ieetWithheldCents > 0 ? 'IEET retenido a declarar en modelo 216 del trimestre' : null,
      bySeries: Array.from(seriesMap.entries())
        .map(([series, agg]) => ({ series, ...agg }))
        .sort((a, b) => a.series.localeCompare(b.series))
    };
  });

  app.get<{ Params: { hotelId: string; year: string; quarter: string } }>(
    '/hotels/:hotelId/iva/303/:year/:quarter/export',
    async (request, reply) => {
      const params = z
        .object({
          year: z.coerce.number().int().min(2000).max(2100),
          quarter: z.coerce.number().int().min(1).max(4)
        })
        .parse(request.params);
      const { from, toExclusive } = quarterRange(params.year, params.quarter);
      const rows = await db.query(
        `SELECT series, number, issued_at, reservation_code, kind, base_cents, iva_cents, total_cents
         FROM invoices
         WHERE hotel_id = $1 AND status IN ('issued', 'rectified')
           AND issued_at >= $2::timestamptz AND issued_at < $3::timestamptz
         ORDER BY issued_at`,
        [request.params.hotelId, from, toExclusive]
      );
      const lines = ['serie;numero;fecha;reserva;tipo;base_cents;iva_cents;total_cents'];
      for (const inv of cast<{
        series: string;
        number: string;
        issued_at: string;
        reservation_code: string;
        kind: string;
        base_cents: number | string;
        iva_cents: number | string;
        total_cents: number | string;
      }>(rows)) {
        lines.push(
          [
            inv.series,
            inv.number,
            new Date(inv.issued_at).toISOString().slice(0, 10),
            inv.reservation_code,
            inv.kind,
            Number(inv.base_cents),
            Number(inv.iva_cents),
            Number(inv.total_cents)
          ].join(';')
        );
      }
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', `attachment; filename="303-${params.year}-Q${params.quarter}.csv"`);
      return lines.join('\n');
    }
  );

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/iva/390', async (request) => {
    const query = z
      .object({ year: z.coerce.number().int().min(2000).max(2100) })
      .parse(request.query);
    const byQuarter = [];
    const seriesMap = new Map<string, { baseCents: number; ivaCents: number; totalCents: number; count: number }>();
    let annualBaseCents = 0;
    let annualIvaCents = 0;
    let annualTotalCents = 0;
    let invoiceCount = 0;
    let rectificationCount = 0;
    for (let quarter = 1; quarter <= 4; quarter++) {
      const { from, toExclusive } = quarterRange(query.year, quarter);
      const rows = await db.query(
        `SELECT series, kind, base_cents, iva_cents, total_cents
         FROM invoices
         WHERE hotel_id = $1 AND status IN ('issued', 'rectified')
           AND issued_at >= $2::timestamptz AND issued_at < $3::timestamptz`,
        [request.params.hotelId, from, toExclusive]
      );
      let qBase = 0;
      let qIva = 0;
      let qTotal = 0;
      for (const inv of cast<{ series: string; kind: string; base_cents: number | string; iva_cents: number | string; total_cents: number | string }>(rows)) {
        const base = Number(inv.base_cents);
        const iva = Number(inv.iva_cents);
        const total = Number(inv.total_cents);
        qBase += base;
        qIva += iva;
        qTotal += total;
        annualBaseCents += base;
        annualIvaCents += iva;
        annualTotalCents += total;
        if (inv.kind === 'rectification') rectificationCount += 1;
        else invoiceCount += 1;
        const agg = seriesMap.get(inv.series) ?? { baseCents: 0, ivaCents: 0, totalCents: 0, count: 0 };
        agg.baseCents += base;
        agg.ivaCents += iva;
        agg.totalCents += total;
        agg.count += 1;
        seriesMap.set(inv.series, agg);
      }
      byQuarter.push({
        quarter,
        period: { from, to: toExclusive },
        casilla01BaseCents: qBase,
        casilla03CuotaCents: qIva,
        totalCents: qTotal
      });
    }
    return {
      hotelId: request.params.hotelId,
      model: '390',
      year: query.year,
      annualBaseCents,
      annualCuotaCents: annualIvaCents,
      annualTotalCents,
      invoiceCount,
      rectificationCount,
      byQuarter,
      bySeries: Array.from(seriesMap.entries())
        .map(([series, agg]) => ({ series, ...agg }))
        .sort((a, b) => a.series.localeCompare(b.series))
    };
  });

  app.get<{ Params: { hotelId: string; year: string } }>(
    '/hotels/:hotelId/iva/390/:year/export',
    async (request, reply) => {
      const params = z
        .object({ year: z.coerce.number().int().min(2000).max(2100) })
        .parse(request.params);
      const rows = await db.query(
        `SELECT series, number, issued_at, reservation_code, kind, base_cents, iva_cents, total_cents
         FROM invoices
         WHERE hotel_id = $1 AND status IN ('issued', 'rectified')
           AND issued_at >= $2::timestamptz AND issued_at < $3::timestamptz
         ORDER BY issued_at`,
        [request.params.hotelId, `${params.year}-01-01`, `${params.year + 1}-01-01`]
      );
      const lines = ['serie;numero;fecha;reserva;tipo;base_cents;iva_cents;total_cents'];
      for (const inv of cast<{
        series: string;
        number: string;
        issued_at: string;
        reservation_code: string;
        kind: string;
        base_cents: number | string;
        iva_cents: number | string;
        total_cents: number | string;
      }>(rows)) {
        lines.push(
          [
            inv.series,
            inv.number,
            new Date(inv.issued_at).toISOString().slice(0, 10),
            inv.reservation_code,
            inv.kind,
            Number(inv.base_cents),
            Number(inv.iva_cents),
            Number(inv.total_cents)
          ].join(';')
        );
      }
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', `attachment; filename="390-${params.year}.csv"`);
      return lines.join('\n');
    }
  );

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/fiscal-close', async (request) => {
    const query = z.object({ year: z.coerce.number().int().min(2000).max(2100) }).parse(request.query);
    const from = `${query.year}-01-01`;
    const to = `${query.year}-12-31`;
    const journal = await db.query(
      `SELECT department,
              SUM(revenue_cents) AS revenue_cents,
              SUM(cost_cents) AS cost_cents
       FROM journal_entries
       WHERE hotel_id = $1 AND entry_date >= $2::date AND entry_date <= $3::date
       GROUP BY department ORDER BY department`,
      [request.params.hotelId, from, to]
    );
    const departments = cast<{ department: string; revenue_cents: string; cost_cents: string }>(journal).map((r) => ({
      department: r.department,
      revenueCents: Number(r.revenue_cents),
      costCents: Number(r.cost_cents),
      grossOperatingCents: Number(r.revenue_cents) - Number(r.cost_cents)
    }));
    const gopCents = departments.reduce((acc, d) => acc + d.grossOperatingCents, 0);
    const invoices = await db.query(
      `SELECT EXTRACT(QUARTER FROM issued_at)::int AS quarter,
              SUM(base_cents) AS base_cents, SUM(iva_cents) AS iva_cents, SUM(total_cents) AS total_cents,
              COUNT(*) AS count
       FROM invoices
       WHERE hotel_id = $1 AND status IN ('issued', 'rectified') AND kind = 'invoice'
         AND issued_at >= $2::timestamptz AND issued_at < ($3::date + INTERVAL '1 day')
       GROUP BY 1 ORDER BY 1`,
      [request.params.hotelId, from, to]
    );
    const invoiceRows = cast<{ quarter: number; base_cents: string; iva_cents: string; total_cents: string; count: string }>(invoices);
    const ivaByQuarter = [1, 2, 3, 4].map((q) => {
      const row = invoiceRows.find((r) => Number(r.quarter) === q);
      return {
        quarter: q,
        baseCents: row ? Number(row.base_cents) : 0,
        ivaCents: row ? Number(row.iva_cents) : 0,
        totalCents: row ? Number(row.total_cents) : 0,
        invoiceCount: row ? Number(row.count) : 0
      };
    });
    const totalInvoiced = ivaByQuarter.reduce(
      (acc, q) => ({
        baseCents: acc.baseCents + q.baseCents,
        ivaCents: acc.ivaCents + q.ivaCents,
        totalCents: acc.totalCents + q.totalCents,
        invoiceCount: acc.invoiceCount + q.invoiceCount
      }),
      { baseCents: 0, ivaCents: 0, totalCents: 0, invoiceCount: 0 }
    );
    return {
      hotelId: request.params.hotelId,
      year: query.year,
      departments,
      gopCents,
      resultCents: gopCents,
      ivaByQuarter,
      totalInvoiced
    };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/ieet/216', async (request) => {
    const query = z
      .object({ year: z.coerce.number().int().min(2000).max(2100), quarter: z.coerce.number().int().min(1).max(4) })
      .parse(request.query);
    const { from, toExclusive } = quarterRange(query.year, query.quarter);
    const rows = await db.query(
      `SELECT category, SUM(ieet_cents) AS withheld_cents, COUNT(*) AS doc_count
       FROM invoices
       WHERE hotel_id = $1 AND status IN ('issued', 'rectified')
         AND ieet_cents <> 0
         AND issued_at >= $2::timestamptz AND issued_at < $3::timestamptz
       GROUP BY category ORDER BY category`,
      [request.params.hotelId, from, toExclusive]
    );
    const byCategory = cast<{ category: string; withheld_cents: string; doc_count: string }>(rows).map((r) => ({
      category: r.category,
      withheldCents: Number(r.withheld_cents),
      documentCount: Number(r.doc_count)
    }));
    const totalWithheldCents = byCategory.reduce((acc, c) => acc + c.withheldCents, 0);
    return {
      hotelId: request.params.hotelId,
      model: '216',
      year: query.year,
      quarter: query.quarter,
      byCategory,
      totalWithheldCents
    };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/347', async (request) => {
    const query = z.object({ year: z.coerce.number().int().min(2000).max(2100) }).parse(request.query);
    const rows = await db.query(
      `SELECT customer_nif, SUM(base_cents) AS base_cents, SUM(total_cents) AS total_cents, COUNT(*) AS doc_count
       FROM invoices
       WHERE hotel_id = $1 AND status IN ('issued', 'rectified')
         AND customer_nif IS NOT NULL
         AND issued_at >= $2::timestamptz AND issued_at < ($3::date + INTERVAL '1 day')
       GROUP BY customer_nif ORDER BY total_cents DESC`,
      [request.params.hotelId, `${query.year}-01-01`, `${query.year}-12-31`]
    );
    const byCustomer = cast<{ customer_nif: string; base_cents: string; total_cents: string; doc_count: string }>(rows).map((r) => {
      const totalCents = Number(r.total_cents);
      return {
        customerNif: r.customer_nif,
        baseCents: Number(r.base_cents),
        totalCents,
        documentCount: Number(r.doc_count),
        declarable: totalCents > 300507
      };
    });
    return {
      hotelId: request.params.hotelId,
      model: '347',
      year: query.year,
      thresholdCents: 300507,
      declarableCount: byCustomer.filter((c) => c.declarable).length,
      byCustomer
    };
  });

  app.post<{ Body: unknown }>('/invoices', async (request, reply) => {
    const input = z
      .object({
        reservationCode: z.string().min(1),
        issuerNif: z.string().regex(/^[A-Z0-9]{9}$/, 'expected Spanish NIF/CIF'),
        category: z.enum(['5', '4', '3', '2', '1', 'apartment', 'aparthotel', 'hostal']).default('4'),
        exemptGuests: z.coerce.number().int().min(0).default(0),
        series: z.string().min(1).max(10).default('F'),
        customerNif: z.string().regex(/^[A-Z0-9]{9}$|^$|^\\s*$/).optional()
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

    const year = new Date().getUTCFullYear();
    const { number, numberSeq } = await nextInvoiceNumber(db, reservation.hotelId as string, input.series, year);
    const last = await db.queryOne<{ huella: string }>('SELECT huella FROM invoices ORDER BY issued_at DESC LIMIT 1');
    const issuedAt = new Date().toISOString();
    const signature = huella(last?.huella ?? null, {
      id: number,
      issuerNif: input.issuerNif,
      issuedAt,
      baseCents
    });
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO invoices
         (id, hotel_id, reservation_code, number, series, number_seq, issuer_nif, issued_at,
          base_cents, iva_cents, ieet_cents, total_cents, huella, prev_huella,
          category, nights, guests, exempt_guests, customer_nif)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       RETURNING *`,
      [
        id, reservation.hotelId, input.reservationCode, number, input.series, numberSeq, input.issuerNif,
        issuedAt, baseCents, iva, ieet, baseCents + iva + ieet, signature, last?.huella ?? null,
        input.category, nights, guests, input.exemptGuests, input.customerNif || null
      ]
    );
    reply.code(201);
    return row;
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/invoices/:id/rectifications', async (request, reply) => {
    const original = await db.queryOne('SELECT * FROM invoices WHERE id = $1 AND kind = \'invoice\' AND status = \'issued\'', [
      request.params.id
    ]);
    if (!original) throw NotFoundError(`issued invoice ${request.params.id} not found`);
    const input = z.object({ reason: z.string().min(1) }).parse(request.body);
    const rectified = await db.queryOne("SELECT id FROM invoices WHERE rectifies_invoice_id = $1 AND kind = 'rectification'", [
      original.id
    ]);
    if (rectified) throw ConflictError(`invoice ${String(original.number)} already rectified`);

    const year = new Date().getUTCFullYear();
    const { number, numberSeq } = await nextInvoiceNumber(db, original.hotel_id as string, 'R', year);
    const last = await db.queryOne<{ huella: string }>('SELECT huella FROM invoices ORDER BY issued_at DESC LIMIT 1');
    const issuedAt = new Date().toISOString();
    const baseCents = -Number(original.base_cents);
    const ivaCents = -Number(original.iva_cents);
    const ieetCents = -Number(original.ieet_cents);
    const signature = huella(last?.huella ?? null, {
      id: number,
      issuerNif: String(original.issuer_nif),
      issuedAt,
      baseCents
    });
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO invoices
         (id, hotel_id, reservation_code, number, series, number_seq, issuer_nif, issued_at,
          base_cents, iva_cents, ieet_cents, total_cents, huella, prev_huella,
          kind, status, rectifies_invoice_id, category, nights, guests, exempt_guests, customer_nif)
       VALUES ($1, $2, $3, $4, 'R', $5, $6, $7::timestamptz, $8, $9, $10, $11, $12, $13,
               'rectification', 'issued', $14, $15, $16, $17, $18, $19)
       RETURNING *`,
      [
        id, original.hotel_id, original.reservation_code, number, numberSeq, original.issuer_nif,
        issuedAt, baseCents, ivaCents, ieetCents, baseCents + ivaCents + ieetCents, signature,
        last?.huella ?? null, original.id, original.category, original.nights, original.guests, original.exempt_guests, original.customer_nif ?? null
      ]
    );
    await db.query("UPDATE invoices SET status = 'rectified' WHERE id = $1", [original.id]);
    reply.code(201);
    return { rectification: row, rectified: original.number, reason: input.reason };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/invoices', async (request) => {
    const query = z
      .object({ kind: z.enum(['invoice', 'rectification']).optional(), status: z.string().optional() })
      .parse(request.query);
    return cast(
      await db.query(
        `SELECT * FROM invoices
         WHERE hotel_id = $1 AND ($2::text IS NULL OR kind = $2) AND ($3::text IS NULL OR status = $3)
         ORDER BY issued_at DESC LIMIT 200`,
        [request.params.hotelId, query.kind ?? null, query.status ?? null]
      )
    );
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

  app.get<{ Params: { id: string } }>('/invoices/:id/print', async (request, reply) => {
    const invoice = await db.queryOne('SELECT * FROM invoices WHERE id = $1', [request.params.id]);
    if (!invoice) throw NotFoundError(`invoice ${request.params.id} not found`);
    reply.header('content-type', 'text/html; charset=utf-8');
    return invoiceHtml(invoice);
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

  app.post<{ Params: { id: string } }>('/invoices/:id/verifactu/send', async (request) => {
    const invoice = await db.queryOne<Record<string, unknown> & VerifactuRow>('SELECT * FROM invoices WHERE id = $1', [request.params.id]);
    if (!invoice) throw NotFoundError(`invoice ${request.params.id} not found`);
    if (invoice.aeat_status === 'sent') throw ConflictError('invoice already sent to AEAT');
    const xml = buildVerifactuXml(
      {
        number: String(invoice.number),
        issuer_nif: String(invoice.issuer_nif),
        issued_at: invoice.issued_at,
        base_cents: invoice.base_cents,
        iva_cents: invoice.iva_cents,
        ieet_cents: invoice.ieet_cents,
        total_cents: invoice.total_cents,
        huella: String(invoice.huella),
        prev_huella: invoice.prev_huella === null ? null : String(invoice.prev_huella),
        kind: String(invoice.kind)
      },
      invoice.prev_huella === null ? null : String(invoice.prev_huella)
    );
    const result = await sendVerifactu(xml);
    const row = await db.queryOne(
      "UPDATE invoices SET aeat_csv = $2, aeat_status = 'sent', aeat_sent_at = now(), aeat_mode = $3 WHERE id = $1 RETURNING id, number, aeat_csv, aeat_status, aeat_sent_at, aeat_mode",
      [request.params.id, result.csv, result.mode]
    );
    return { invoice: row, mode: result.mode, estado: result.estado };
  });

  app.get<{ Params: { id: string } }>('/invoices/:id/verifactu/status', async (request) => {
    const invoice = await db.queryOne(
      'SELECT id, number, aeat_csv, aeat_status, aeat_sent_at, aeat_mode FROM invoices WHERE id = $1',
      [request.params.id]
    );
    if (!invoice) throw NotFoundError(`invoice ${request.params.id} not found`);
    return invoice;
  });
}
