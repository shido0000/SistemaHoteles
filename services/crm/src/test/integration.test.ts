import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import { after, before, test } from 'node:test';

import { Db, OutboxPoller, PmsClient } from '@sistema/service-kit';
import { registerRoutes } from '../app';

const DATABASE_URL = process.env.DATABASE_URL;
const options = DATABASE_URL ? { skip: false } : { skip: 'DATABASE_URL not set; integration test skipped' };

let db: Db;
let app: FastifyInstance;
let poller: OutboxPoller;

before(async () => {
  if (!DATABASE_URL) return;
  db = new Db(DATABASE_URL);
  await db.migrate(undefined, 'crm-test');
  const pms = new PmsClient({ baseUrl: 'http://127.0.0.1:1' });
  poller = new OutboxPoller(pms, {}, { intervalMs: 60000 });
  app = Fastify({ logger: false });
  await registerRoutes(app, db, pms, poller);
  await app.ready();
});

after(async () => {
  if (!DATABASE_URL) return;
  poller.stop();
  await app.close();
  await db.close();
});

interface InjectResult {
  statusCode: number;
  json: () => unknown;
}

async function inject(method: string, url: string, payload?: unknown): Promise<InjectResult> {
  return app.inject({ method, url, payload } as never) as unknown as Promise<InjectResult>;
}

test('consents can be granted, updated and listed', options, async () => {
  const id = crypto.randomUUID();
  await db.query(
    `INSERT INTO profiles (id, hotel_id, pms_guest_id, email, first_name, last_name, stays, last_seen_at)
     VALUES ($1, $2, $3, 'consent@example.com', 'Ana', 'Garcia', 1, now())`,
    [id, crypto.randomUUID(), crypto.randomUUID()]
  );
  const created = await inject('POST', `/profiles/${id}/consents`, {
    consentType: 'marketing',
    granted: true,
    source: 'web'
  });
  assert.equal(created.statusCode, 201);
  const updated = await inject('POST', `/profiles/${id}/consents`, { consentType: 'marketing', granted: false });
  assert.equal(updated.statusCode, 201);
  const listed = await inject('GET', `/profiles/${id}/consents`);
  assert.equal(listed.statusCode, 200);
  const consents = listed.json() as Array<{ granted: boolean }>;
  assert.equal(consents.length, 1);
  assert.equal(consents[0].granted, false);
});

test('export returns the full RGPD package', options, async () => {
  const id = crypto.randomUUID();
  await db.query(
    `INSERT INTO profiles (id, hotel_id, pms_guest_id, email, first_name, last_name, stays, last_seen_at)
     VALUES ($1, $2, $3, 'export@example.com', 'Luis', 'Perez', 2, now())`,
    [id, crypto.randomUUID(), crypto.randomUUID()]
  );
  await inject('POST', `/profiles/${id}/consents`, { consentType: 'profiling', granted: true });
  const res = await inject('GET', `/profiles/${id}/export`);
  assert.equal(res.statusCode, 200);
  const body = res.json() as { profile: { email: string }; consents: unknown[]; reviews: unknown[] };
  assert.equal(body.profile.email, 'export@example.com');
  assert.equal(body.consents.length, 1);
});

test('anonymize blanks personal data for inactive profiles', options, async () => {
  const id = crypto.randomUUID();
  await db.query(
    `INSERT INTO profiles (id, hotel_id, pms_guest_id, email, first_name, last_name, stays, last_seen_at)
     VALUES ($1, $2, $3, 'old@example.com', 'Marta', 'Lopez', 1, now() - interval '10 years')`,
    [id, crypto.randomUUID(), crypto.randomUUID()]
  );
  const res = await inject('POST', '/admin/anonymize?inactiveYears=5');
  assert.equal(res.statusCode, 200);
  const row = await db.queryOne<{ email: string | null; first_name: string | null; anonymized_at: Date }>(
    'SELECT email, first_name, anonymized_at FROM profiles WHERE id = $1',
    [id]
  );
  assert.equal(row?.email, null);
  assert.equal(row?.first_name, null);
  assert.ok(row?.anonymized_at);
});

test('export 404s for unknown profiles', options, async () => {
  const res = await inject('GET', `/profiles/${crypto.randomUUID()}/export`);
  assert.equal(res.statusCode, 404);
});
