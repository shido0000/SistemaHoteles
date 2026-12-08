const PMS = 'http://localhost:3001';
const CHECKIN = 'http://localhost:3011';
const HR = 'http://localhost:3013';
const PAY = 'http://localhost:3005';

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

  const onboarded = await api(PMS, 'POST', '/onboarding', {
    name: `P Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B11122233',
    city: 'Granada',
    roomsPerFloor: 2,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 4, basePriceCents: 15000 }]
  });
  assertEq(onboarded.status, 201, 'hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;
  const rpList = await api(PMS, 'GET', `/hotels/${hotelId}/rate-plans`);
  const ratePlanId = rpList.json[0].id;

  // --- Self check-out con pago del folio
  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `p${stamp}@example.com`,
    firstName: 'Nuria',
    lastName: 'Campos',
    language: 'es'
  });
  const res = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    ratePlanId,
    checkIn: iso(-2),
    checkOut: iso(1),
    adults: 2,
    channel: 'direct'
  });
  assertEq(res.status, 201, 'reservation created');
  const code = res.json.code;
  const ci = await api(PMS, 'POST', `/reservations/${code}/check-in`, {});
  assertEq(ci.status, 200, 'reservation checked in');
  await api(PMS, 'POST', `/reservations/${code}/charges`, {
    description: 'Minibar',
    amountCents: 2500
  });

  const summary = await api(CHECKIN, 'GET', `/reservations/${code}/checkout-summary`);
  assertEq(summary.status, 200, 'checkout summary loaded');
  assertEq(summary.json.balanceCents, 47500, 'balance 475.00 (450 room + 25 minibar)');
  assertEq(summary.json.chargesCents, 2500, 'charges 25.00');

  const wrong = await api(CHECKIN, 'POST', `/reservations/${code}/self-checkout`, { email: 'otro@example.com' });
  assertEq(wrong.status, 403, 'self checkout rejected with wrong email');

  const checkout = await api(CHECKIN, 'POST', `/reservations/${code}/self-checkout`, {
    email: `P${stamp}@example.com`
  });
  assertEq(checkout.status, 200, 'self checkout executed (case-insensitive email)');
  assertEq(checkout.json.status, 'checked_out', 'reservation checked out');
  assertEq(checkout.json.paidCents, 47500, 'paid 475.00');
  ok(checkout.json.paymentIntentId, 'payment intent id returned');

  const intent = await api(PAY, 'GET', `/intents/${checkout.json.paymentIntentId}`);
  assertEq(intent.status, 200, 'intent readable from payments');
  assertEq(intent.json.status, 'captured', 'intent captured');

  const resAfter = await api(PMS, 'GET', `/reservations/${code}`);
  assertEq(resAfter.json.status, 'checked_out', 'PMS shows checked_out');

  // --- PTO: vacaciones y ausencias
  const emp = await api(HR, 'POST', `/hotels/${hotelId}/employees`, {
    name: 'Jefe P',
    role: 'recepcion'
  });
  assertEq(emp.status, 201, 'employee created');
  const employeeId = emp.json.id;

  const pto1 = await api(HR, 'POST', `/hotels/${hotelId}/pto-requests`, {
    employeeId,
    kind: 'vacation',
    fromDate: iso(2),
    toDate: iso(6)
  });
  assertEq(pto1.status, 201, 'vacation request created');
  assertEq(pto1.json.days, 5, 'five days requested');

  const balance0 = await api(HR, 'GET', `/employees/${employeeId}/pto-balance`);
  assertEq(balance0.json.entitled, 23, 'entitled 23 days');
  assertEq(balance0.json.pending, 5, 'pending 5 days');
  assertEq(balance0.json.remaining, 18, 'remaining 18 days');

  const approved = await api(HR, 'POST', `/pto-requests/${pto1.json.id}/approve`);
  assertEq(approved.status, 200, 'vacation approved');
  assertEq(approved.json.status, 'approved', 'status approved');

  const balance1 = await api(HR, 'GET', `/employees/${employeeId}/pto-balance`);
  assertEq(balance1.json.taken, 5, 'taken 5 days');
  assertEq(balance1.json.remaining, 18, 'remaining 18 days');

  const pto2 = await api(HR, 'POST', `/hotels/${hotelId}/pto-requests`, {
    employeeId,
    kind: 'vacation',
    fromDate: iso(8),
    toDate: iso(38)
  });
  assertEq(pto2.status, 201, '31-day vacation request created');
  const denied = await api(HR, 'POST', `/pto-requests/${pto2.json.id}/approve`);
  assertEq(denied.status, 409, 'approval rejected: balance exceeded');

  const sick = await api(HR, 'POST', `/hotels/${hotelId}/pto-requests`, {
    employeeId,
    kind: 'sick',
    fromDate: iso(1),
    toDate: iso(1)
  });
  assertEq(sick.status, 201, 'sick leave created');
  assertEq(sick.json.days, 1, 'one sick day');
  const sickOk = await api(HR, 'POST', `/pto-requests/${sick.json.id}/approve`);
  assertEq(sickOk.status, 200, 'sick leave approved without vacation balance');

  const list = await api(HR, 'GET', `/hotels/${hotelId}/pto-requests?status=approved`);
  assertEq(list.json.length, 2, 'two approved requests listed');
  ok(list.json.every((r) => r.employee_name === 'Jefe P'), 'employee name joined');

  console.log('smoke-p OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
