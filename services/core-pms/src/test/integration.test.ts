import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';

import { Db } from '@sistema/service-kit';
import { buildApp } from '../app';

const DATABASE_URL = process.env.DATABASE_URL;
const options = DATABASE_URL ? { skip: false } : { skip: 'DATABASE_URL not set; integration test skipped' };

let db: Db;
let app: FastifyInstance;
let inject: (opts: { method: string; url: string; payload?: unknown }) => Promise<{ statusCode: number; json: () => unknown }>;
let hotelId = randomUUID();
let roomTypeId = randomUUID();
let ratePlanId = randomUUID();
let guestId = randomUUID();

before(async () => {
  if (!DATABASE_URL) return;
  db = new Db(DATABASE_URL);
  await db.migrate(undefined, 'core-pms-test');
  hotelId = randomUUID();
  roomTypeId = randomUUID();
  ratePlanId = randomUUID();
  guestId = randomUUID();
  await db.query(`INSERT INTO hotels (id, name, currency) VALUES ($1, 'Test Hotel', 'EUR')`, [hotelId]);
  await db.query(
    `INSERT INTO room_types (id, hotel_id, code, name, total_rooms, max_occupancy)
     VALUES ($1, $2, 'DBL', 'Double', 2, 3)`,
    [roomTypeId, hotelId]
  );
  await db.query(
    `INSERT INTO rate_plans (id, hotel_id, room_type_id, code, name, base_price_cents)
     VALUES ($1, $2, $3, 'BAR', 'Best Available', 12000)`,
    [ratePlanId, hotelId, roomTypeId]
  );
  await db.query(
    `INSERT INTO guests (id, hotel_id, email, first_name, last_name) VALUES ($1, $2, 't@example.com', 'Ana', 'Garcia')`,
    [guestId, hotelId]
  );
  const built = buildApp(db, {});
  await built.ready();
  app = built;
  inject = (opts) => built.inject(opts as never) as unknown as Promise<{ statusCode: number; json: () => unknown }>;
});

after(async () => {
  if (!DATABASE_URL) return;
  await db.query('DELETE FROM reservation_charges WHERE reservation_id IN (SELECT id FROM reservations WHERE hotel_id = $1)', [hotelId]);
  await db.query('DELETE FROM reservations WHERE hotel_id = $1', [hotelId]);
  await db.query('DELETE FROM rate_plans WHERE id = $1', [ratePlanId]);
  await db.query('DELETE FROM room_types WHERE id = $1', [roomTypeId]);
  await db.query('DELETE FROM guests WHERE id = $1', [guestId]);
  await db.query('DELETE FROM hotels WHERE id = $1', [hotelId]);
  await app.close();
  await db.close();
});

async function createReservation(checkIn: string, checkOut: string) {
  const res = await inject({
    method: 'POST',
    url: `/hotels/${hotelId}/reservations`,
    payload: { guestId, roomTypeId, ratePlanId, checkIn, checkOut, adults: 2, channel: 'direct' }
  });
  return res;
}

test('rejects reservation below minStay', options, async () => {
  await inject({
    method: 'PATCH',
    url: `/rate-plans/${ratePlanId}/restrictions`,
    payload: { minStay: 3 }
  });
  const res = await createReservation('2027-05-10', '2027-05-11');
  assert.equal(res.statusCode, 400);
  assert.match(String((res.json() as { message?: string }).message), /minimum stay/i);
  await inject({ method: 'PATCH', url: `/rate-plans/${ratePlanId}/restrictions`, payload: { minStay: 1 } });
});

test('rejects arrival on closed_to_arrival dates', options, async () => {
  await inject({
    method: 'PATCH',
    url: `/rate-plans/${ratePlanId}/restrictions`,
    payload: { closedToArrival: true }
  });
  const res = await createReservation('2027-05-10', '2027-05-12');
  assert.equal(res.statusCode, 400);
  assert.match(String((res.json() as { message?: string }).message), /closed to arrival/i);
  await inject({ method: 'PATCH', url: `/rate-plans/${ratePlanId}/restrictions`, payload: { closedToArrival: false } });
});

test('overbooking buffer allows reservations beyond physical capacity', options, async () => {
  const first = await createReservation('2027-06-01', '2027-06-03');
  assert.equal(first.statusCode, 201);
  const second = await createReservation('2027-06-01', '2027-06-03');
  assert.equal(second.statusCode, 201);
  const third = await createReservation('2027-06-01', '2027-06-03');
  assert.equal(third.statusCode, 409);
  const policy = await inject({ method: 'PATCH', url: `/hotels/${hotelId}/policy`, payload: { overbookingPct: 50 } });
  assert.equal(policy.statusCode, 200);
  const fourth = await createReservation('2027-06-01', '2027-06-03');
  assert.equal(fourth.statusCode, 201);
  await inject({ method: 'PATCH', url: `/hotels/${hotelId}/policy`, payload: { overbookingPct: 0 } });
});

test('no-show flow and stats', options, async () => {
  const created = await createReservation('2027-07-01', '2027-07-02');
  assert.equal(created.statusCode, 201);
  const code = (created.json() as { code: string }).code;
  const noShow = await inject({ method: 'POST', url: `/reservations/${code}/no-show` });
  assert.equal(noShow.statusCode, 200);
  assert.equal((noShow.json() as { status: string }).status, 'no_show');
  const replay = await inject({ method: 'POST', url: `/reservations/${code}/no-show` });
  assert.equal(replay.statusCode, 409);
  const stats = await inject({ method: 'GET', url: `/hotels/${hotelId}/no-show-stats` });
  const body = stats.json() as { totalReservations: number; noShows: number };
  assert.ok(body.totalReservations >= 4);
  assert.ok(body.noShows >= 1);
});
