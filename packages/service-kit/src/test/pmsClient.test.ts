import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, test } from 'node:test';

import { PmsClient } from '../pmsClient';

let server: Server;
let baseUrl = '';
const seen: Array<{ method: string; url: string; apiKey?: string }> = [];

before(async () => {
  server = createServer((req, res) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', apiKey: req.headers['x-api-key'] as string | undefined });
    if (req.url === '/events?after=0&limit=100') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify([
          { id: 1, type: 'reservation.created', payload: { hotelId: 'h1' }, occurred_at: '2026-01-01T00:00:00Z' }
        ])
      );
      return;
    }
    if (req.url === '/boom') {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'upstream exploded' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (addr && typeof addr === 'object') baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('PmsClient sends x-api-key when configured', async () => {
  const client = new PmsClient({ baseUrl, apiKey: 'secret' });
  const result = await client.request<{ ok: boolean }>('GET', '/anything');
  assert.equal(result.ok, true);
  assert.equal(seen[seen.length - 1].apiKey, 'secret');
});

test('PmsClient omits x-api-key when not configured', async () => {
  const client = new PmsClient({ baseUrl });
  await client.request('GET', '/anything');
  assert.equal(seen[seen.length - 1].apiKey, undefined);
});

test('PmsClient events hits the outbox endpoint with after/limit', async () => {
  const client = new PmsClient({ baseUrl });
  const events = await client.events(0);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'reservation.created');
  assert.equal(seen[seen.length - 1].url, '/events?after=0&limit=100');
});

test('PmsClient throws with upstream message and status on error', async () => {
  const client = new PmsClient({ baseUrl });
  await assert.rejects(client.request('GET', '/boom'), (err: Error & { statusCode?: number }) => {
    assert.equal(err.statusCode, 502);
    assert.match(err.message, /upstream exploded/);
    return true;
  });
});
