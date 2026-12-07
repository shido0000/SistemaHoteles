import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import { after, before, test } from 'node:test';

import { Db } from '@sistema/service-kit';
import { registerRoutes } from '../app';

const DATABASE_URL = process.env.DATABASE_URL;
const options = DATABASE_URL ? { skip: false } : { skip: 'DATABASE_URL not set; integration test skipped' };

let db: Db;
let app: FastifyInstance;
let direccionToken = '';
const secret = 'test-secret';

before(async () => {
  if (!DATABASE_URL) return;
  db = new Db(DATABASE_URL);
  await db.migrate(undefined, 'gateway-test');
  await db.query('DELETE FROM users');
  app = Fastify({ logger: false });
  await registerRoutes(app, db, { jwtSecret: secret, routes: [] });
  await app.ready();
});

after(async () => {
  if (!DATABASE_URL) return;
  await app.close();
  await db.close();
});

interface InjectResult {
  statusCode: number;
  json: () => unknown;
}

async function inject(method: string, url: string, payload?: unknown, token?: string): Promise<InjectResult> {
  return app.inject({
    method,
    url,
    payload,
    headers: token ? { authorization: `Bearer ${token}` } : {}
  } as never) as unknown as Promise<InjectResult>;
}

test('first user can bootstrap without auth and login returns a JWT', options, async () => {
  const email = `boot-${crypto.randomUUID()}@example.com`;
  const created = await inject('POST', '/auth/users', {
    email,
    password: 'supersecret1',
    role: 'direccion'
  });
  assert.equal(created.statusCode, 201);
  const login = await inject('POST', '/auth/login', { email, password: 'supersecret1' });
  assert.equal(login.statusCode, 200);
  const body = login.json() as { token: string; user: { role: string } };
  assert.ok(body.token.split('.').length === 3);
  assert.equal(body.user.role, 'direccion');
  direccionToken = body.token;
});

test('login rejects wrong password', options, async () => {
  const email = `bad-${crypto.randomUUID()}@example.com`;
  await inject('POST', '/auth/users', { email, password: 'supersecret1', role: 'recepcion' });
  const res = await inject('POST', '/auth/login', { email, password: 'wrong-password' });
  assert.equal(res.statusCode, 401);
});

test('only direccion can create users once bootstrapped', options, async () => {
  const email = `rec-${crypto.randomUUID()}@example.com`;
  await inject('POST', '/auth/users', { email, password: 'supersecret1', role: 'recepcion' });
  const login = await inject('POST', '/auth/login', { email, password: 'supersecret1' });
  const { token } = login.json() as { token: string };
  const forbidden = await inject(
    'POST',
    '/auth/users',
    { email: `x-${crypto.randomUUID()}@example.com`, password: 'supersecret1', role: 'gerente' },
    token
  );
  assert.equal(forbidden.statusCode, 401);
});

test('rgpd access log restricted to direccion and audit rows are written', options, async () => {
  const recEmail = `rec2-${crypto.randomUUID()}@example.com`;
  await inject('POST', '/auth/users', { email: recEmail, password: 'supersecret1', role: 'recepcion' }, direccionToken);
  const recLogin = await inject('POST', '/auth/login', { email: recEmail, password: 'supersecret1' });
  const recToken = (recLogin.json() as { token: string }).token;

  const denied = await inject('GET', '/rgpd/access-log', undefined, recToken);
  assert.equal(denied.statusCode, 401);

  await inject('GET', '/v1/crm/profiles/some-id', undefined, direccionToken);
  const log = await inject('GET', '/rgpd/access-log', undefined, direccionToken);
  assert.equal(log.statusCode, 200);
  const rows = log.json() as Array<{ action: string; resource: string }>;
  assert.ok(rows.length >= 1);
  assert.equal(rows[0].action, 'read');
  assert.match(rows[0].resource, /\/v1\/crm\/profiles/);
});

test('requests without token are rejected', options, async () => {
  const res = await inject('GET', '/rgpd/access-log');
  assert.equal(res.statusCode, 401);
});
