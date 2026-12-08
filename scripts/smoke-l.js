const PMS = 'http://localhost:3001';
const REV = 'http://localhost:3004';
const OPS = 'http://localhost:3006';
const FIN = 'http://localhost:3012';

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

async function main() {
  const stamp = Date.now();
  const year = new Date().getUTCFullYear();

  const onboarded = await api(PMS, 'POST', '/onboarding', {
    name: `L Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B55566677',
    city: 'Bilbao',
    roomsPerFloor: 2,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 4, basePriceCents: 15000 }]
  });
  assertEq(onboarded.status, 201, 'hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;
  const rpList = await api(PMS, 'GET', `/hotels/${hotelId}/rate-plans`);
  const ratePlanId = rpList.json[0].id;

  // --- RMS autopilot: compset below our price + empty hotel -> suggestion drops ~15%
  for (const day of [iso(10), iso(11), iso(12)]) {
    await api(REV, 'POST', `/compset/${hotelId}/rates`, {
      competitor: 'CompLow',
      roomTypeCode: 'STD',
      date: day,
      priceCents: 11000
    });
  }

  const run = await api(REV, 'POST', `/rms/${hotelId}/autopilot/run`, { checkIn: iso(10), checkOut: iso(12) });
  assertEq(run.status, 200, 'autopilot run executed');
  assertEq(run.json.evaluated >= 1, true, 'recommendations evaluated');
  const applied = run.json.applied.find((a) => a.ratePlanId === ratePlanId);
  ok(applied, 'rate plan repriced by autopilot');
  assertEq(applied.previous, 15000, 'previous price 150.00');
  assertEq(applied.newPriceCents, 12750, 'new price 127.50 (-15%)');
  assertEq(applied.deltaPct, -15, 'delta -15%');
  ok(run.json.skipped >= 0, 'skipped count present');

  const plans = await api(PMS, 'GET', `/hotels/${hotelId}/rate-plans`);
  const updated = plans.json.find((p) => p.id === ratePlanId);
  assertEq(Number(updated.base_price_cents), 12750, 'rate plan persisted in PMS');

  // Second run with tight cap: no further changes
  const run2 = await api(REV, 'POST', `/rms/${hotelId}/autopilot/run`, { checkIn: iso(10), checkOut: iso(12), maxDeltaPct: 0 });
  assertEq(run2.status, 200, 'second autopilot run with cap 0%');
  ok(run2.json.applied.every((a) => a.deltaPct === 0) || run2.json.applied.length === 0, 'cap respected');

  // --- Housekeeping auto-assign
  const att1 = await api(OPS, 'POST', `/hotels/${hotelId}/attendants`, { name: `Ana L ${stamp}`, shift: 'morning' });
  const att2 = await api(OPS, 'POST', `/hotels/${hotelId}/attendants`, { name: `Beto L ${stamp}`, shift: 'morning' });
  assertEq(att1.status, 201, 'attendant 1 created');
  assertEq(att2.status, 201, 'attendant 2 created');

  const t1 = await api(OPS, 'POST', '/tasks', { hotelId, roomNumber: '101', type: 'departure_clean', priority: 'high' });
  const t2 = await api(OPS, 'POST', '/tasks', { hotelId, roomNumber: '102', type: 'stayover' });
  const t3 = await api(OPS, 'POST', '/tasks', { hotelId, roomNumber: '103', type: 'stayover' });
  assertEq(t1.status, 201, 'tasks created');

  const auto = await api(OPS, 'POST', `/hotels/${hotelId}/housekeeping/auto-assign`, {});
  assertEq(auto.status, 200, 'auto-assign executed');
  assertEq(auto.json.assigned, 3, 'three tasks assigned');
  const totalNow = auto.json.byAttendant.reduce((acc, a) => acc + a.assignedNow, 0);
  assertEq(totalNow, 3, 'assignments balanced across attendants');
  ok(auto.json.byAttendant.every((a) => Math.abs(a.pendingTotal - 1.5) < 1), 'loads balanced (1-2 per attendant)');

  const tasks = await api(OPS, 'GET', `/tasks?hotelId=${hotelId}&status=in_progress`);
  const assigned = tasks.json.filter((t) => t.assignee_id === att1.json.id || t.assignee_id === att2.json.id);
  assertEq(assigned.length, 3, 'all tasks have assignee');
  ok(assigned.some((t) => t.priority === 'high'), 'high priority task assigned');

  const auto2 = await api(OPS, 'POST', `/hotels/${hotelId}/housekeeping/auto-assign`, {});
  assertEq(auto2.json.assigned, 0, 'nothing left to assign');

  // --- Modelo 347
  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `l${stamp}@example.com`,
    firstName: 'Carmen',
    lastName: 'Ruíz',
    language: 'es'
  });
  const guestId = guest.json.id;

  const resA = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId, checkIn: iso(20), checkOut: iso(23), adults: 2, channel: 'corporate'
  });
  assertEq(resA.status, 201, 'reservation A');
  const charge = await api(PMS, 'POST', `/reservations/${resA.json.code}/charges`, {
    description: 'Evento corporativo',
    amountCents: 400000
  });
  assertEq(charge.status, 201, 'charge posted to folio');
  const resB = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId, checkIn: iso(25), checkOut: iso(26), adults: 1, channel: 'corporate'
  });
  assertEq(resB.status, 201, 'reservation B');

  const invA = await api(FIN, 'POST', '/invoices', {
    reservationCode: resA.json.code, issuerNif: 'B55566677', series: 'F', customerNif: 'B87654321'
  });
  assertEq(invA.status, 201, 'invoice A with customer NIF');
  assertEq(invA.json.customer_nif, 'B87654321', 'customer NIF stored');

  const invB = await api(FIN, 'POST', '/invoices', {
    reservationCode: resB.json.code, issuerNif: 'B55566677', series: 'F', customerNif: 'B87654321'
  });
  assertEq(invB.status, 201, 'invoice B same customer NIF');

  const invC = await api(FIN, 'POST', '/invoices', {
    reservationCode: resB.json.code, issuerNif: 'B55566677', series: 'F', customerNif: 'B11223344'
  });
  assertEq(invC.status, 201, 'invoice C other customer');

  const invD = await api(FIN, 'POST', '/invoices', {
    reservationCode: resB.json.code, issuerNif: 'B55566677', series: 'F'
  });
  assertEq(invD.status, 201, 'invoice D without customer NIF');

  const m347 = await api(FIN, 'GET', `/hotels/${hotelId}/347?year=${year}`);
  assertEq(m347.status, 200, 'modelo 347 loaded');
  assertEq(m347.json.thresholdCents, 300507, '347 threshold 3005,07 EUR');
  const big = m347.json.byCustomer.find((c) => c.customerNif === 'B87654321');
  ok(big, 'customer with two invoices present');
  assertEq(big.declarable, true, 'customer above threshold declarable');
  ok(big.totalCents > 300507, `total above threshold (${big.totalCents} cents)`);
  assertEq(big.documentCount, 2, 'two documents aggregated');
  const small = m347.json.byCustomer.find((c) => c.customerNif === 'B11223344');
  ok(small, 'small customer present');
  assertEq(small.declarable, false, 'customer below threshold not declarable');
  ok(!m347.json.byCustomer.some((c) => c.customerNif === null), 'invoices without NIF excluded');
  assertEq(m347.json.declarableCount, 1, 'one declarable customer');

  console.log('smoke-l OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
