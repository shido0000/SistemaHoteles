const PMS = 'http://localhost:3001';
const FNB = 'http://localhost:3007';
const MSG = 'http://localhost:3010';
const OPS = 'http://localhost:3006';

async function api(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

function ok(condition, label) {
  if (!condition) {
    console.error(`FAIL ${label}`);
    process.exit(1);
  }
  console.log(`ok - ${label}`);
}

function assertEq(actual, expected, label) {
  ok(JSON.stringify(actual) === JSON.stringify(expected), `${label} (got ${JSON.stringify(actual)})`);
}

function iso(offset) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

async function onboard(name, city) {
  const res = await api(PMS, 'POST', '/onboarding', {
    name,
    currency: 'EUR',
    taxId: 'B88888888',
    city,
    roomsPerFloor: 2,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 3, basePriceCents: 15000 }]
  });
  assertEq(res.status, 201, `${name} onboarded`);
  return res.json.hotel.id;
}

async function main() {
  const stamp = Date.now();
  const city = `Barcelona`;
  const from = iso(1);
  const to = iso(2);

  // --- Chain availability (multi-property)
  const hotelA = await onboard(`H Hotel A ${stamp}`, city);
  const hotelB = await onboard(`H Hotel B ${stamp}`, city);

  const chain = await api(PMS, 'GET', `/chain/availability?from=${from}&to=${to}&city=${encodeURIComponent(city)}`);
  assertEq(chain.status, 200, 'chain availability loaded');
  const entryA = chain.json.hotels.find((h) => h.hotelId === hotelA);
  const entryB = chain.json.hotels.find((h) => h.hotelId === hotelB);
  ok(entryA && entryB, 'both same-city hotels in chain availability');
  assertEq(entryA.roomTypes[0].minAvailable, 3, 'hotel A full availability');
  assertEq(entryA.roomTypes[0].fromPriceCents, 15000, 'hotel A from price');
  assertEq(entryA.bookable, true, 'hotel A bookable');

  const guest = await api(PMS, 'POST', `/hotels/${hotelA}/guests`, {
    email: `h${stamp}@example.com`,
    firstName: 'Marta',
    lastName: 'Puig',
    language: 'es'
  });
  assertEq(guest.status, 201, 'guest created');
  const guestId = guest.json.id;

  const rtA = await api(PMS, 'GET', `/hotels/${hotelA}/room-types`);
  const roomTypeId = rtA.json.find((r) => r.code === 'STD').id;
  const rpA = await api(PMS, 'GET', `/hotels/${hotelA}/rate-plans`);
  const ratePlanId = rpA.json.find((r) => r.roomTypeId === roomTypeId || r.room_type_id === roomTypeId).id;

  const res1 = await api(PMS, 'POST', `/hotels/${hotelA}/reservations`, {
    guestId, roomTypeId, ratePlanId, checkIn: from, checkOut: to, adults: 2, channel: 'direct'
  });
  assertEq(res1.status, 201, 'reservation for tomorrow created');

  const chainAfter = await api(PMS, 'GET', `/chain/availability?from=${from}&to=${to}&city=${encodeURIComponent(city)}`);
  const entryAAfter = chainAfter.json.hotels.find((h) => h.hotelId === hotelA);
  assertEq(entryAAfter.roomTypes[0].minAvailable, 2, 'hotel A availability reduced by booking');
  const entryBAfter = chainAfter.json.hotels.find((h) => h.hotelId === hotelB);
  assertEq(entryBAfter.roomTypes[0].minAvailable, 3, 'hotel B untouched');

  // --- Messaging journeys (pre-arrival)
  const tpl = await api(MSG, 'POST', `/hotels/${hotelA}/templates`, {
    code: `pre-${stamp}`,
    channel: 'email',
    body: 'Hola {{guestFirstName}}, tu reserva {{reservationCode}} llega manana.'
  });
  assertEq(tpl.status, 201, 'template created');

  const journey = await api(MSG, 'POST', `/hotels/${hotelA}/journeys`, {
    triggerType: 'pre_arrival_1d',
    templateCode: `pre-${stamp}`
  });
  assertEq(journey.status, 201, 'journey created');

  const run1 = await api(MSG, 'POST', `/hotels/${hotelA}/journeys/run`, { date: from });
  assertEq(run1.status, 200, 'journey run executed');
  const pre = run1.json.journeys.find((j) => j.triggerType === 'pre_arrival_1d');
  assertEq(pre.sent, 1, 'pre-arrival message sent');
  assertEq(pre.skipped, 0, 'no duplicates on first run');

  const run2 = await api(MSG, 'POST', `/hotels/${hotelA}/journeys/run`, { date: from });
  const pre2 = run2.json.journeys.find((j) => j.triggerType === 'pre_arrival_1d');
  assertEq(pre2.sent, 0, 'rerun sends nothing (dedupe)');
  assertEq(pre2.skipped, 1, 'rerun skipped already-sent reservation');

  const journeyList = await api(MSG, 'GET', `/hotels/${hotelA}/journeys`);
  const stored = journeyList.json.find((j) => j.triggerType === 'pre_arrival_1d');
  assertEq(stored.runCount, 1, 'journey run recorded');

  const sent = await api(MSG, 'GET', `/reservations/${res1.json.code}/messages`);
  ok(sent.json.some((m) => m.trigger_source === 'journey' && m.template_code === `pre-${stamp}`), 'journey message stored with source journey');
  ok(sent.json.some((m) => m.body.includes('Hola Marta') && m.body.includes(res1.json.code)), 'template rendered with vars');

  // --- F&B par levels and alerts
  const par = await api(FNB, 'POST', `/hotels/${hotelA}/stock/par-levels`, {
    lines: [
      { ingredient: 'tomate', minQty: 50 },
      { ingredient: 'aceite', minQty: 10 }
    ]
  });
  assertEq(par.status, 201, 'par levels upserted');

  const alerts1 = await api(FNB, 'GET', `/hotels/${hotelA}/stock/alerts`);
  assertEq(alerts1.status, 200, 'stock alerts loaded');
  const tomato1 = alerts1.json.alerts.find((a) => a.ingredient === 'tomate');
  ok(tomato1, 'tomate below par flagged');
  assertEq(tomato1.onHand, 0, 'tomate on hand zero');
  assertEq(tomato1.shortfall, 50, 'tomate shortfall 50');

  const stockIn = await api(FNB, 'POST', `/hotels/${hotelA}/stock`, { ingredient: 'tomate', qty: 100, unit: 'kg', type: 'in' });
  assertEq(stockIn.status, 201, 'stock in 100 kg tomate');

  const alerts2 = await api(FNB, 'GET', `/hotels/${hotelA}/stock/alerts`);
  ok(!alerts2.json.alerts.some((a) => a.ingredient === 'tomate'), 'tomate cleared from alerts after stock in');
  ok(alerts2.json.alerts.some((a) => a.ingredient === 'aceite'), 'aceite still flagged');

  // --- Housekeeping productivity (ops)
  const attendant = await api(OPS, 'POST', `/hotels/${hotelA}/attendants`, { name: 'Marta Limpieza', shift: 'morning' });
  assertEq(attendant.status, 201, 'attendant created');

  const task1 = await api(OPS, 'POST', '/tasks', { hotelId: hotelA, roomNumber: '101', type: 'stayover' });
  const task2 = await api(OPS, 'POST', '/tasks', { hotelId: hotelA, roomNumber: '102', type: 'departure_clean' });
  await api(OPS, 'POST', `/tasks/${task1.json.id}/assign`, { assigneeId: attendant.json.id });
  await api(OPS, 'POST', `/tasks/${task2.json.id}/assign`, { assigneeId: attendant.json.id });
  await api(OPS, 'POST', `/tasks/${task1.json.id}/complete`, {});

  const prod = await api(OPS, 'GET', `/hotels/${hotelA}/housekeeping/productivity?from=${iso(-1)}&to=${iso(1)}`);
  assertEq(prod.status, 200, 'productivity loaded');
  const row = prod.json.find((p) => p.attendantId === attendant.json.id);
  ok(row, 'attendant in productivity report');
  assertEq(row.completedTasks, 1, 'one completed task');
  assertEq(row.pendingTasks, 1, 'one pending task');
  ok(typeof row.avgMinutesPerTask === 'number', 'avg minutes per task numeric');

  console.log('smoke-h OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
