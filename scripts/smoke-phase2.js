const PMS = 'http://localhost:3001';
const REVENUE = 'http://localhost:3004';
const PAYMENTS = 'http://localhost:3005';

async function api(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

function assertEq(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error(`FAIL ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    process.exit(1);
  }
  console.log(`ok - ${label}`);
}

async function main() {
  const hotel = await api(PMS, 'POST', '/hotels', { name: 'Hotel RMS Test', currency: 'EUR' });
  assertEq(hotel.status, 201, 'create hotel');
  const hotelId = hotel.json.id;

  const rt = await api(PMS, 'POST', `/hotels/${hotelId}/room-types`, { code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 5 });
  const roomTypeId = rt.json.id;
  for (let i = 1; i <= 5; i++) await api(PMS, 'POST', `/hotels/${hotelId}/rooms`, { roomTypeId, number: `1${i}0`, floor: 1 });
  const rp = await api(PMS, 'POST', `/hotels/${hotelId}/rate-plans`, { roomTypeId, code: 'BAR', name: 'Best Available', basePriceCents: 15000 });
  const ratePlanId = rp.json.id;
  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, { email: 'rms@example.com', firstName: 'Rita', lastName: 'Msa', language: 'es' });
  const guestId = guest.json.id;

  for (let i = 0; i < 3; i++) {
    const res = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
      guestId, roomTypeId, ratePlanId, checkIn: '2026-05-10', checkOut: '2026-05-13', adults: 2, channel: 'direct'
    });
    assertEq(res.status, 201, `reservation ${i + 1}/3`);
  }

  await api(REVENUE, 'POST', `/compset/${hotelId}/rates`, { competitor: 'Comp A', roomTypeCode: 'STD', date: '2026-05-11', priceCents: 17000 });
  const index = await api(REVENUE, 'GET', `/compset/${hotelId}/index?from=2026-05-10&to=2026-05-13`);
  assertEq(index.json.ourAvgPriceCents, 15000, 'compset our avg 150.00 EUR');
  assertEq(index.json.marketAvgPriceCents, 17000, 'compset market avg 170.00 EUR');

  const recs = await api(REVENUE, 'POST', `/rms/${hotelId}/recommendations`, { checkIn: '2026-05-10', checkOut: '2026-05-13' });
  assertEq(recs.status, 200, 'rms recommendations');
  const rec = recs.json.recommendations[0];
  assertEq(rec.currentOccupancyPct, 60, 'current occupancy 60%');
  assertEq(rec.occupancyPct, 42, 'blended occupancy 42% (0.7*60 + 0.3*forecast 0)');
  assertEq(rec.compsetIndex, 113.33, 'compset index 113.33');
  assertEq(rec.suggestedPriceCents, 14250, 'suggested 14250 (42% occ -> -1000bps, index>110 -> +500bps)');

  const apply = await api(REVENUE, 'POST', `/rms/${hotelId}/apply`, { ratePlanId, checkIn: '2026-05-10', checkOut: '2026-05-13' });
  assertEq(apply.status, 200, 'rms apply');
  assertEq(apply.json.newPriceCents, 14250, 'applied new price 14250');
  const plans = await api(PMS, 'GET', `/hotels/${hotelId}/rate-plans`);
  assertEq(Number(plans.json[0].base_price_cents), 14250, 'PMS rate plan updated by RMS');

  const ca = await api(REVENUE, 'POST', `/crs/${hotelId}/corporate-accounts`, { name: 'Acme Corp', rateCode: 'ACME', discountPct: 10 });
  assertEq(ca.status, 201, 'corporate account created');
  const block = await api(REVENUE, 'POST', `/crs/${hotelId}/blocks`, { name: 'Congreso Tech', roomTypeId, checkIn: '2026-06-01', checkOut: '2026-06-03', roomsAllotted: 10 });
  assertEq(block.status, 201, 'block created');
  const pickup = await api(REVENUE, 'POST', `/crs/blocks/${block.json.id}/pickup`, { rooms: 4 });
  assertEq(pickup.json.pickup, 4, 'block pickup 4 rooms');

  const res4 = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId, checkIn: '2026-05-20', checkOut: '2026-05-22', adults: 2, channel: 'direct'
  });
  const code4 = res4.json.code;

  const pi = await api(PAYMENTS, 'POST', '/intents', { reservationCode: code4, hotelId, amountCents: 30000, currency: 'EUR' });
  assertEq(pi.status, 201, 'payment intent created');
  assertEq(pi.json.status, 'requires_payment', 'intent requires_payment');
  const piId = pi.json.id;

  const badCapture = await api(PAYMENTS, 'POST', `/intents/${piId}/capture`);
  assertEq(badCapture.status, 409, 'capture before authorize rejected 409');

  await api(PAYMENTS, 'POST', `/intents/${piId}/authorize`);
  const captured = await api(PAYMENTS, 'POST', `/intents/${piId}/capture`);
  assertEq(captured.json.status, 'captured', 'intent captured');
  const folio = await api(PMS, 'GET', `/reservations/${code4}/folio`);
  assertEq(folio.json.paymentsTotalCents, 30000, 'capture posted folio payment 300.00 EUR');
  assertEq(folio.json.balanceCents, res4.json.totalCents - 30000, 'folio balance reflects captured payment');

  const refunded = await api(PAYMENTS, 'POST', `/intents/${piId}/refund`, { amountCents: 10000 });
  assertEq(refunded.json.intent.status, 'partially_refunded', 'partial refund 100.00 EUR');
  const refunded2 = await api(PAYMENTS, 'POST', `/intents/${piId}/refund`, {});
  assertEq(refunded2.json.intent.status, 'refunded', 'full refund completes');

  const remit = await api(PAYMENTS, 'POST', `/hotels/${hotelId}/remittances`, { channel: 'booking_com', periodFrom: '2026-05-01', periodTo: '2026-05-31', grossCents: 100000, commissionPct: 15 });
  assertEq(remit.json.commissionCents, 15000, 'OTA remittance commission 15%');
  assertEq(remit.json.netCents, 85000, 'OTA remittance net 850.00 EUR');

  console.log('SMOKE PHASE 2 OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
