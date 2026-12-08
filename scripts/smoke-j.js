const PMS = 'http://localhost:3001';
const FIN = 'http://localhost:3012';

async function api(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const ct = res.headers.get('content-type') ?? '';
  if (ct.includes('csv')) return { status: res.status, text: await res.text() };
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
    name: `J Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B11122233',
    city: 'Valencia',
    roomsPerFloor: 2,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 3, basePriceCents: 18000 }]
  });
  assertEq(onboarded.status, 201, 'hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;
  const rpList = await api(PMS, 'GET', `/hotels/${hotelId}/rate-plans`);
  const ratePlanId = rpList.json[0].id;

  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `j${stamp}@example.com`,
    firstName: 'Lucia',
    lastName: 'Marin',
    language: 'es'
  });
  const guestId = guest.json.id;

  const res1 = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId, checkIn: iso(-2), checkOut: iso(0), adults: 2, channel: 'direct'
  });
  assertEq(res1.status, 201, 'reservation 1 (2 nights)');
  const res2 = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId, checkIn: iso(-1), checkOut: iso(0), adults: 2, channel: 'direct'
  });
  assertEq(res2.status, 201, 'reservation 2 (1 night)');

  const journal = await api(FIN, 'POST', `/hotels/${hotelId}/journal`, {
    entryDate: `${year}-06-15`,
    department: 'rooms',
    concept: 'Habitaciones ejercicio',
    revenueCents: 500000,
    costCents: 200000
  });
  assertEq(journal.status, 201, 'journal entry posted');

  const inv1 = await api(FIN, 'POST', '/invoices', { reservationCode: res1.json.code, issuerNif: 'B11122233', series: 'F', category: '4' });
  assertEq(inv1.status, 201, 'invoice 1 issued');
  assertEq(inv1.json.base_cents, 36000, 'invoice 1 base 2 nights x 180.00');
  assertEq(inv1.json.iva_cents, 3600, 'invoice 1 IVA 10%');
  assertEq(inv1.json.ieet_cents, 1000, 'invoice 1 IEET 2.50 EUR x 2 pax x 2 noches');

  const inv2 = await api(FIN, 'POST', '/invoices', { reservationCode: res2.json.code, issuerNif: 'B11122233', series: 'F', category: '4' });
  assertEq(inv2.json.base_cents, 18000, 'invoice 2 base 1 night');

  const inv3 = await api(FIN, 'POST', '/invoices', { reservationCode: res2.json.code, issuerNif: 'B11122233', series: 'B', category: '4' });
  assertEq(inv3.json.base_cents, 18000, 'invoice 3 series B');

  const rect = await api(FIN, 'POST', `/invoices/${inv2.json.id}/rectifications`, { reason: 'Datos erróneos' });
  assertEq(rect.status, 201, 'rectification issued');
  assertEq(rect.json.rectification.base_cents, -18000, 'rectification negates base');

  // --- Modelo 303
  const m303 = await api(FIN, 'GET', `/hotels/${hotelId}/iva/303?year=${year}&quarter=${quarter}`);
  assertEq(m303.status, 200, 'modelo 303 loaded');
  assertEq(m303.json.casilla01BaseCents, 54000, 'casilla 01 base (36000+18000+18000-18000)');
  assertEq(m303.json.casilla03CuotaCents, 5400, 'casilla 03 cuota IVA 10%');
  assertEq(m303.json.totalResultadoCents, 59400, 'total 303');
  assertEq(m303.json.invoiceCount, 3, 'three invoices');
  assertEq(m303.json.rectificationCount, 1, 'one rectification');
  assertEq(m303.json.ieetWithheldCents, 1500, 'IEET withheld net (1000+500+500-500)');
  const seriesF = m303.json.bySeries.find((s) => s.series === 'F');
  assertEq(seriesF.baseCents, 54000, 'series F base (36000+18000)');
  const seriesB = m303.json.bySeries.find((s) => s.series === 'B');
  assertEq(seriesB.baseCents, 18000, 'series B base');
  const seriesR = m303.json.bySeries.find((s) => s.series === 'R');
  assertEq(seriesR.baseCents, -18000, 'series R rectification base');
  ok(m303.json.modelo216Note !== null, 'modelo 216 note present');

  // Other quarter empty
  const other = await api(FIN, 'GET', `/hotels/${hotelId}/iva/303?year=${year}&quarter=${quarter === 4 ? 1 : quarter + 1}`);
  assertEq(other.json.casilla01BaseCents, 0, 'other quarter empty');

  // --- CSV export (libro registro)
  const csv = await api(FIN, 'GET', `/hotels/${hotelId}/iva/303/${year}/${quarter}/export`);
  assertEq(csv.status, 200, 'csv export loaded');
  const csvLines = csv.text.trim().split('\n');
  assertEq(csvLines.length, 5, 'csv header + 4 rows');
  ok(csvLines[0].startsWith('serie;numero;fecha;reserva;tipo;base_cents;iva_cents;total_cents'), 'csv header');
  ok(csvLines.some((l) => l.includes(inv1.json.number) && l.includes(';36000;3600;')), 'csv row for invoice 1');
  ok(csvLines.some((l) => l.includes('-18000')), 'csv row for rectification');

  // --- Cierre de ejercicio
  const close = await api(FIN, 'GET', `/hotels/${hotelId}/fiscal-close?year=${year}`);
  assertEq(close.status, 200, 'fiscal close loaded');
  const rooms = close.json.departments.find((d) => d.department === 'rooms');
  ok(rooms, 'rooms department in close');
  assertEq(rooms.revenueCents, 500000, 'journal revenue');
  assertEq(rooms.costCents, 200000, 'journal cost');
  assertEq(close.json.gopCents, 300000, 'GOP 300000');
  const q = close.json.ivaByQuarter.find((x) => x.quarter === quarter);
  assertEq(q.baseCents, 72000, 'quarter invoiced base (kind=invoice only)');
  assertEq(q.invoiceCount, 3, 'quarter invoice count');
  assertEq(close.json.totalInvoiced.ivaCents, 7200, 'year IVA total');

  console.log('smoke-j OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
