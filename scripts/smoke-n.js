const PMS = 'http://localhost:3001';
const BE = 'http://localhost:3002';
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
    name: `N Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B33344455',
    city: 'Sevilla',
    roomsPerFloor: 2,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 4, basePriceCents: 15000 }]
  });
  assertEq(onboarded.status, 201, 'hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;
  const rpList = await api(PMS, 'GET', `/hotels/${hotelId}/rate-plans`);
  const ratePlanId = rpList.json[0].id;

  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `n${stamp}@example.com`,
    firstName: 'Marta',
    lastName: 'López',
    language: 'es'
  });

  const resA = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    ratePlanId,
    checkIn: iso(5),
    checkOut: iso(7),
    adults: 2,
    channel: 'direct'
  });
  assertEq(resA.status, 201, 'reservation A');
  await api(PMS, 'POST', `/reservations/${resA.json.code}/charges`, {
    description: 'Late checkout',
    amountCents: 5000
  });

  const invA = await api(FIN, 'POST', '/invoices', {
    reservationCode: resA.json.code,
    issuerNif: 'B33344455',
    series: 'F'
  });
  assertEq(invA.status, 201, 'invoice A issued');
  assertEq(Number(invA.json.baseCents ?? invA.json.base_cents), 35000, 'invoice A base 350.00');

  const resB = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    ratePlanId,
    checkIn: iso(8),
    checkOut: iso(9),
    adults: 2,
    channel: 'direct'
  });
  assertEq(resB.status, 201, 'reservation B');
  const invB = await api(FIN, 'POST', '/invoices', {
    reservationCode: resB.json.code,
    issuerNif: 'B33344455',
    series: 'F'
  });
  assertEq(invB.status, 201, 'invoice B issued');

  // --- Modelo 390: resumen anual de IVA
  const m390 = await api(FIN, 'GET', `/hotels/${hotelId}/iva/390?year=${year}`);
  assertEq(m390.status, 200, 'modelo 390 loaded');
  assertEq(m390.json.model, '390', 'model 390');
  assertEq(m390.json.annualBaseCents, 50000, 'annual base 500.00');
  assertEq(m390.json.annualCuotaCents, 5000, 'annual IVA 50.00 (10%)');
  const expectedTotal = Number(invA.json.total_cents) + Number(invB.json.total_cents);
  assertEq(m390.json.annualTotalCents, expectedTotal, 'annual total matches issued invoices');
  assertEq(m390.json.invoiceCount, 2, 'two invoices');
  const q = m390.json.byQuarter.find((x) => x.quarter === quarter);
  ok(q, 'current quarter present');
  assertEq(q.casilla01BaseCents, 50000, 'current quarter base 500.00');
  assertEq(m390.json.byQuarter.filter((x) => x.quarter !== quarter).every((x) => x.casilla01BaseCents === 0), true, 'other quarters empty');
  const seriesF = m390.json.bySeries.find((s) => s.series === 'F');
  ok(seriesF, 'series F aggregated');
  assertEq(seriesF.count, 2, 'series F two documents');

  const csv = await fetch(`${FIN}/hotels/${hotelId}/iva/390/${year}/export`).then((r) => r.text());
  ok(csv.startsWith('serie;numero;fecha;reserva;tipo;base_cents;iva_cents;total_cents'), '390 CSV header');
  assertEq(csv.trim().split('\n').length, 3, '390 CSV two invoice rows');

  // --- Depósito con enlace de pago en la reserva del motor
  const booking = await api(BE, 'POST', '/bookings', {
    hotelId,
    roomTypeId,
    ratePlanId,
    checkIn: iso(12),
    checkOut: iso(14),
    adults: 2,
    guest: {
      email: `n-booking-${stamp}@example.com`,
      firstName: 'Pedro',
      lastName: 'García',
      language: 'es'
    },
    depositPct: 30
  });
  assertEq(booking.status, 201, 'booking with deposit created');
  assertEq(booking.json.depositPct, 30, 'deposit pct 30 echoed');
  ok(booking.json.paymentIntent, 'payment intent created');
  assertEq(booking.json.paymentIntent.amount_cents, 9000, 'deposit 30% of 300.00 = 90.00');
  assertEq(booking.json.paymentIntent.status, 'requires_payment', 'intent requires payment');

  const intents = await api('http://localhost:3005', 'GET', `/reservations/${booking.json.reservationCode}/intents`);
  assertEq(intents.status, 200, 'intents listed from payments');
  assertEq(intents.json.length, 1, 'one intent persisted');

  const plain = await api(BE, 'POST', '/bookings', {
    hotelId,
    roomTypeId,
    ratePlanId,
    checkIn: iso(16),
    checkOut: iso(17),
    adults: 1,
    guest: {
      email: `n-plain-${stamp}@example.com`,
      firstName: 'Laura',
      lastName: 'Sanz',
      language: 'es'
    }
  });
  assertEq(plain.status, 201, 'booking without deposit');
  assertEq(plain.json.paymentIntent, null, 'no intent without depositPct');

  console.log('smoke-n OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
