const PMS = 'http://localhost:3001';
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
  const quarter = Math.floor(new Date().getUTCMonth() / 3) + 1;

  const onboarded = await api(PMS, 'POST', '/onboarding', {
    name: `K Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B33344455',
    city: 'Sevilla',
    roomsPerFloor: 2,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 3, basePriceCents: 20000 }]
  });
  assertEq(onboarded.status, 201, 'hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;

  const rpMod = await api(PMS, 'POST', `/hotels/${hotelId}/rate-plans`, {
    roomTypeId,
    code: 'BAR-MOD',
    name: 'Flexible moderada',
    basePriceCents: 20000,
    cancellationPolicy: 'moderate'
  });
  assertEq(rpMod.status, 201, 'moderate rate plan created');
  const ratePlanId = rpMod.json.id;

  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `k${stamp}@example.com`,
    firstName: 'Elena',
    lastName: 'Vidal',
    language: 'es'
  });
  const guestId = guest.json.id;

  const res = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId, checkIn: iso(1), checkOut: iso(3), adults: 2, channel: 'direct'
  });
  assertEq(res.status, 201, 'reservation created (moderate policy)');
  const code = res.json.code;
  assertEq(res.json.totalCents, 40000, 'reservation total 2 nights x 200.00');

  // --- Cancellation quote
  const quote = await api(PMS, 'GET', `/reservations/${code}/cancellation-quote`);
  assertEq(quote.status, 200, 'cancellation quote loaded');
  assertEq(quote.json.policy, 'moderate', 'policy from rate plan');
  assertEq(quote.json.daysToArrival, 1, 'one day to arrival');
  assertEq(quote.json.penaltyPct, 50, 'moderate penalty 50% under 3 days');
  assertEq(quote.json.penaltyCents, 20000, 'penalty 200.00');
  assertEq(quote.json.refundCents, 20000, 'refund 200.00');
  assertEq(quote.json.cancellable, true, 'cancellable');

  // Quote for far-future reservation: no penalty
  const res2 = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId, checkIn: iso(30), checkOut: iso(32), adults: 2, channel: 'direct'
  });
  const quote2 = await api(PMS, 'GET', `/reservations/${res2.json.code}/cancellation-quote`);
  assertEq(quote2.json.penaltyPct, 0, 'no penalty with 30 days notice');
  assertEq(quote2.json.refundCents, res2.json.totalCents, 'full refund far in advance');

  // --- Self-service cancellation
  const badEmail = await api(PMS, 'POST', `/reservations/${code}/cancel-self`, { email: 'otro@example.com' });
  assertEq(badEmail.status, 403, 'cancel-self rejected with wrong email');

  const self = await api(PMS, 'POST', `/reservations/${code}/cancel-self`, { email: `K${stamp}@EXAMPLE.com` });
  assertEq(self.status, 200, 'cancel-self accepted (email case-insensitive)');
  assertEq(self.json.status, 'cancelled', 'reservation cancelled');

  const charges = await api(PMS, 'GET', `/reservations/${code}`);
  ok(charges.json.charges.some((c) => c.amountCents === 20000), 'penalty charge posted to folio');

  const quoteAfter = await api(PMS, 'GET', `/reservations/${code}/cancellation-quote`);
  assertEq(quoteAfter.status, 409, 'quote after cancellation conflicts');

  // --- Modelo 216
  const inv = await api(FIN, 'POST', '/invoices', { reservationCode: res2.json.code, issuerNif: 'B33344455', series: 'F', category: '4' });
  assertEq(inv.status, 201, 'invoice issued with IEET');
  ok(inv.json.ieet_cents > 0, `IEET withheld (${inv.json.ieet_cents} cents)`);

  const m216 = await api(FIN, 'GET', `/hotels/${hotelId}/ieet/216?year=${year}&quarter=${quarter}`);
  assertEq(m216.status, 200, 'modelo 216 loaded');
  assertEq(m216.json.model, '216', 'model 216');
  const cat4 = m216.json.byCategory.find((c) => c.category === '4');
  ok(cat4, 'category 4 present');
  assertEq(cat4.withheldCents, inv.json.ieet_cents, 'withheld matches invoice');
  assertEq(m216.json.totalWithheldCents, inv.json.ieet_cents, 'total withheld');

  console.log('smoke-k OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
