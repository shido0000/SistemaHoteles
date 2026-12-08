import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ConflictError, NotFoundError } from '@sistema/shared';
import type { Db, QueryRow } from '../db';
import { recordEvent } from './reservations';

function cast<T>(rows: QueryRow[]): T[] {
  return rows as unknown as T[];
}

function isoDay(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function serializeAccount(row: QueryRow, exposureCents: number | null) {
  return {
    id: row.id,
    hotelId: row.hotel_id,
    name: row.name,
    taxId: row.tax_id ?? null,
    rateCode: row.rate_code ?? null,
    discountPct: Number(row.discount_pct),
    creditLimitCents: row.credit_limit_cents === null ? null : Number(row.credit_limit_cents),
    paymentTermsDays: Number(row.payment_terms_days),
    status: row.status,
    ...(exposureCents === null ? {} : { exposureCents })
  };
}

interface ArAgingEntry {
  accountId: string;
  name: string;
  paymentTermsDays: number;
  exposureCents: number;
  buckets: { current: number; d31_60: number; d61_90: number; d90_plus: number };
}

async function computeArAging(db: Db, hotelId: string): Promise<ArAgingEntry[]> {
  const accounts = await db.query('SELECT * FROM corporate_accounts WHERE hotel_id = $1 ORDER BY name', [hotelId]);
  const today = Date.now();
  const result: ArAgingEntry[] = [];
  for (const account of cast<QueryRow>(accounts)) {
    const accountId = String(account.id);
    const items: Array<{ amount: number; days: number }> = [];
    const resRows = await db.query(
      `SELECT r.check_out,
              r.total_cents
              + COALESCE((SELECT SUM(c.amount_cents) FROM reservation_charges c WHERE c.reservation_id = r.id), 0)
              - COALESCE((SELECT SUM(p.amount_cents) FROM reservation_payments p WHERE p.reservation_id = r.id AND p.status = 'received'), 0) AS balance
       FROM reservations r
       WHERE r.corporate_account_id = $1 AND r.status IN ('confirmed','checked_in','checked_out')`,
      [accountId]
    );
    for (const r of cast<{ check_out: unknown; balance: string }>(resRows)) {
      if (Number(r.balance) <= 0) continue;
      const days = Math.max(0, Math.round((today - Date.parse(`${isoDay(r.check_out)}T00:00:00Z`)) / 86400000));
      items.push({ amount: Number(r.balance), days });
    }
    const masterRows = await db.query(
      `SELECT f.amount_cents, f.kind, f.posted_at
       FROM master_folio_charges f
       JOIN group_blocks b ON b.id = f.block_id
       WHERE b.corporate_account_id = $1`,
      [accountId]
    );
    for (const f of cast<{ amount_cents: number; kind: string; posted_at: unknown }>(masterRows)) {
      const signed = f.kind === 'charge' ? Number(f.amount_cents) : -Number(f.amount_cents);
      if (signed <= 0) continue;
      const days = Math.max(0, Math.round((today - new Date(f.posted_at as string).getTime()) / 86400000));
      items.push({ amount: signed, days });
    }
    const buckets = { current: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
    let total = 0;
    for (const item of items) {
      total += item.amount;
      if (item.days <= 30) buckets.current += item.amount;
      else if (item.days <= 60) buckets.d31_60 += item.amount;
      else if (item.days <= 90) buckets.d61_90 += item.amount;
      else buckets.d90_plus += item.amount;
    }
    result.push({
      accountId,
      name: String(account.name),
      paymentTermsDays: Number(account.payment_terms_days),
      exposureCents: total,
      buckets
    });
  }
  return result;
}

export async function corporateExposureCents(db: Db, accountId: string): Promise<number> {
  const reservations = await db.queryOne<{ total: string }>(
    `SELECT COALESCE(SUM(
       r.total_cents
       + COALESCE((SELECT SUM(c.amount_cents) FROM reservation_charges c WHERE c.reservation_id = r.id), 0)
       - COALESCE((SELECT SUM(p.amount_cents) FROM reservation_payments p WHERE p.reservation_id = r.id AND p.status = 'received'), 0)
     ), 0) AS total
     FROM reservations r
     WHERE r.corporate_account_id = $1 AND r.status IN ('confirmed','checked_in','checked_out')`,
    [accountId]
  );
  const master = await db.queryOne<{ total: string }>(
    `SELECT COALESCE(SUM(CASE WHEN f.kind = 'charge' THEN f.amount_cents ELSE -f.amount_cents END), 0) AS total
     FROM master_folio_charges f
     JOIN group_blocks b ON b.id = f.block_id
     WHERE b.corporate_account_id = $1`,
    [accountId]
  );
  return Number(reservations?.total ?? 0) + Number(master?.total ?? 0);
}

export function registerCorporateRoutes(app: FastifyInstance, db: Db): void {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/corporate-accounts', async (request, reply) => {
    const input = z
      .object({
        name: z.string().min(1).max(120),
        taxId: z.string().max(32).optional(),
        rateCode: z.string().max(32).optional(),
        discountPct: z.coerce.number().int().min(0).max(100).default(0),
        creditLimitCents: z.coerce.number().int().min(0).optional(),
        paymentTermsDays: z.coerce.number().int().min(0).max(180).default(30)
      })
      .parse(request.body ?? {});
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const row = await db.queryOne(
      `INSERT INTO corporate_accounts (id, hotel_id, name, tax_id, rate_code, discount_pct, credit_limit_cents, payment_terms_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [
        randomUUID(),
        request.params.hotelId,
        input.name,
        input.taxId ?? null,
        input.rateCode ?? null,
        input.discountPct,
        input.creditLimitCents ?? null,
        input.paymentTermsDays
      ]
    );
    reply.code(201);
    return serializeAccount(row as QueryRow, 0);
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/corporate-accounts', async (request) => {
    const rows = await db.query('SELECT * FROM corporate_accounts WHERE hotel_id = $1 ORDER BY name', [request.params.hotelId]);
    return cast<QueryRow>(rows).map((a) => serializeAccount(a, null));
  });

  app.get<{ Params: { accountId: string } }>('/corporate-accounts/:accountId', async (request) => {
    const account = await db.queryOne('SELECT * FROM corporate_accounts WHERE id = $1', [request.params.accountId]);
    if (!account) throw NotFoundError(`corporate account ${request.params.accountId} not found`);
    const exposure = await corporateExposureCents(db, request.params.accountId);
    return { ...serializeAccount(account, null), exposureCents: exposure };
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/corporate/ar-aging', async (request) => {
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    return computeArAging(db, request.params.hotelId);
  });

  app.post<{ Params: { hotelId: string } }>('/hotels/:hotelId/corporate/ar-reminders/run', async (request) => {
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const aging = await computeArAging(db, request.params.hotelId);
    const messages: Record<number, string> = {
      1: 'Primer recordatorio de pago: su cuenta presenta importes vencidos hace más de 30 días. Rogamos regularicen a la mayor brevedad.',
      2: 'Segundo recordatorio: existen importes vencidos hace más de 60 días. Contacte con administración para regularizar la deuda.',
      3: 'Último aviso antes de suspender la línea de crédito: importes vencidos hace más de 90 días.'
    };
    const created = [];
    const skipped = [];
    for (const entry of aging) {
      const overdue = entry.buckets.d31_60 + entry.buckets.d61_90 + entry.buckets.d90_plus;
      if (overdue <= 0) continue;
      const level = entry.buckets.d90_plus > 0 ? 3 : entry.buckets.d61_90 > 0 ? 2 : 1;
      const existing = await db.queryOne(
        "SELECT id, level FROM ar_reminders WHERE account_id = $1 AND status = 'pending' ORDER BY level DESC LIMIT 1",
        [entry.accountId]
      );
      if (existing && Number(existing.level) >= level) {
        skipped.push({ accountId: entry.accountId, name: entry.name, level, pendingReminderId: String(existing.id) });
        continue;
      }
      const row = await db.queryOne(
        `INSERT INTO ar_reminders (id, hotel_id, account_id, level, overdue_cents, message)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [randomUUID(), request.params.hotelId, entry.accountId, level, overdue, messages[level]]
      );
      created.push({
        id: String((row as QueryRow).id),
        accountId: entry.accountId,
        name: entry.name,
        level,
        overdueCents: overdue,
        message: messages[level],
        status: 'pending'
      });
    }
    return { hotelId: request.params.hotelId, created, skipped };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/corporate/ar-reminders', async (request) => {
    const query = z.object({ status: z.enum(['pending', 'sent']).optional() }).parse(request.query);
    const conditions = ['r.hotel_id = $1'];
    const params: unknown[] = [request.params.hotelId];
    if (query.status) {
      params.push(query.status);
      conditions.push(`r.status = $${params.length}`);
    }
    const rows = cast<QueryRow>(
      await db.query(
        `SELECT r.*, a.name AS account_name FROM ar_reminders r
         JOIN corporate_accounts a ON a.id = r.account_id
         WHERE ${conditions.join(' AND ')} ORDER BY r.created_at DESC`,
        params
      )
    );
    return rows.map((row) => ({
      id: String(row.id),
      accountId: String(row.account_id),
      accountName: String(row.account_name),
      level: Number(row.level),
      overdueCents: Number(row.overdue_cents),
      message: row.message,
      status: row.status,
      createdAt: row.created_at,
      sentAt: row.sent_at
    }));
  });

  app.post<{ Params: { id: string } }>('/corporate/ar-reminders/:id/send', async (request) => {
    const reminder = await db.queryOne('SELECT * FROM ar_reminders WHERE id = $1', [request.params.id]);
    if (!reminder) throw NotFoundError(`reminder ${request.params.id} not found`);
    if (reminder.status !== 'pending') throw ConflictError(`reminder is ${String(reminder.status)}, not pending`);
    const row = await db.queryOne(
      "UPDATE ar_reminders SET status = 'sent', sent_at = now() WHERE id = $1 RETURNING *",
      [request.params.id]
    );
    return {
      id: String((row as QueryRow).id),
      status: (row as QueryRow).status,
      sentAt: (row as QueryRow).sent_at
    };
  });

  app.post<{ Params: { hotelId: string } }>('/hotels/:hotelId/group-blocks/auto-release', async (request) => {
    const hotel = await db.queryOne('SELECT id FROM hotels WHERE id = $1', [request.params.hotelId]);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found`);
    const rows = await db.query(
      "UPDATE group_blocks SET status = 'released' WHERE hotel_id = $1 AND status = 'open' AND cutoff_date < CURRENT_DATE RETURNING id, name",
      [request.params.hotelId]
    );
    for (const row of cast<QueryRow>(rows)) {
      await recordEvent(db, 'group_block.released', { blockId: row.id, hotelId: request.params.hotelId, name: row.name });
    }
    return { released: rows.length, ids: cast<{ id: string }>(rows).map((r) => r.id) };
  });

  app.get<{ Params: { id: string } }>('/group-blocks/:id/master-folio', async (request) => {
    const block = await db.queryOne('SELECT * FROM group_blocks WHERE id = $1', [request.params.id]);
    if (!block) throw NotFoundError(`group block ${request.params.id} not found`);
    const rows = await db.query('SELECT * FROM master_folio_charges WHERE block_id = $1 ORDER BY posted_at', [block.id]);
    const entries = cast<{ id: string; description: string; amount_cents: number; kind: string; posted_at: string }>(rows);
    const charges = entries.filter((e) => e.kind === 'charge');
    const payments = entries.filter((e) => e.kind === 'payment');
    const balance = charges.reduce((acc, e) => acc + Number(e.amount_cents), 0) - payments.reduce((acc, e) => acc + Number(e.amount_cents), 0);
    return {
      blockId: block.id,
      corporateAccountId: block.corporate_account_id ?? null,
      charges: charges.map((e) => ({ id: e.id, description: e.description, amountCents: Number(e.amount_cents), postedAt: e.posted_at })),
      payments: payments.map((e) => ({ id: e.id, description: e.description, amountCents: Number(e.amount_cents), postedAt: e.posted_at })),
      balanceCents: balance
    };
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/group-blocks/:id/master-folio/charges', async (request, reply) => {
    const input = z
      .object({ description: z.string().min(1), amountCents: z.coerce.number().int().min(1) })
      .parse(request.body ?? {});
    const block = await db.queryOne('SELECT * FROM group_blocks WHERE id = $1', [request.params.id]);
    if (!block) throw NotFoundError(`group block ${request.params.id} not found`);
    const row = await db.queryOne(
      `INSERT INTO master_folio_charges (id, block_id, description, amount_cents, kind) VALUES ($1, $2, $3, $4, 'charge') RETURNING *`,
      [randomUUID(), block.id, input.description, input.amountCents]
    );
    await recordEvent(db, 'master_folio.charge', { blockId: block.id, hotelId: block.hotel_id, amountCents: input.amountCents });
    reply.code(201);
    return { id: (row as QueryRow).id, description: input.description, amountCents: input.amountCents };
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/group-blocks/:id/master-folio/payments', async (request, reply) => {
    const input = z
      .object({ amountCents: z.coerce.number().int().min(1), method: z.enum(['card', 'transfer', 'cash']).default('transfer') })
      .parse(request.body ?? {});
    const block = await db.queryOne('SELECT * FROM group_blocks WHERE id = $1', [request.params.id]);
    if (!block) throw NotFoundError(`group block ${request.params.id} not found`);
    const folio = await db.queryOne<{ balance: string }>(
      `SELECT COALESCE(SUM(CASE WHEN kind = 'charge' THEN amount_cents ELSE -amount_cents END), 0) AS balance
       FROM master_folio_charges WHERE block_id = $1`,
      [block.id]
    );
    const balance = Number(folio?.balance ?? 0);
    if (input.amountCents > balance) throw ConflictError(`payment exceeds master folio balance (${balance})`);
    const row = await db.queryOne(
      `INSERT INTO master_folio_charges (id, block_id, description, amount_cents, kind, method) VALUES ($1, $2, $3, $4, 'payment', $5) RETURNING *`,
      [randomUUID(), block.id, `Cobro ${input.method}`, input.amountCents, input.method]
    );
    await recordEvent(db, 'master_folio.payment', { blockId: block.id, hotelId: block.hotel_id, amountCents: input.amountCents, method: input.method });
    reply.code(201);
    return {
      id: (row as QueryRow).id,
      amountCents: input.amountCents,
      remainingCents: balance - input.amountCents
    };
  });
}

export function assertCorporateAccount(db: Db, hotelId: string, accountId: string): Promise<QueryRow> {
  return (async () => {
    const account = await db.queryOne('SELECT * FROM corporate_accounts WHERE id = $1', [accountId]);
    if (!account || account.hotel_id !== hotelId) {
      throw NotFoundError(`corporate account ${accountId} not found in hotel ${hotelId}`);
    }
    if (account.status !== 'active') throw ConflictError(`corporate account is ${String(account.status)}`);
    return account;
  })();
}
