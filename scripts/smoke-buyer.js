const PMS = 'http://localhost:3001';
const FINANCE = 'http://localhost:3012';
const PAYMENTS = 'http://localhost:3005';
const OPS = 'http://localhost:3006';
const CRM = 'http://localhost:3009';
const MESSAGING = 'http://localhost:3010';
const CHECKIN = 'http://localhost:3011';
const BI = 'http://localhost:3014';

async function api(base, method, path, body, headers = {}, raw = false) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': raw ? 'text/csv' : 'application/json', ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

function assertEq(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error(`FAIL ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    process.exit(1);
  }
  console.log(`ok - ${label}`);
}

function ok(condition, label) {
  if (!condition) {
    console.error(`FAIL ${label}`);
    process.exit(1);
  }
  console.log(`ok - ${label}`);
}

function iso(offset) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

async function main() {
  // R1: onboarding wizard
  const onboarded = await api(PMS, 'POST', '/onboarding', {
    name: `Buyer Hotel ${Date.now()}`,
    currency: 'EUR',
    taxId: 'B12345678',
    city: 'Barcelona',
    roomsPerFloor: 5,
    roomTypes: [
      { code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 6, basePriceCents: 10000 },
      { code: 'STE', name: 'Suite', maxOccupancy: 4, totalRooms: 2, basePriceCents: 20000 }
    ]
  });
  assertEq(onboarded.status, 201, 'onboarding creates hotel with rooms and rate plans');
  const hotelId = onboarded.json.hotel.id;
  ok(onboarded.json.roomTypes.length === 2, 'onboarding returns room types');
  const rooms = await api(PMS, 'GET', `/hotels/${hotelId}/rooms`);
  assertEq(rooms.json.length, 8, 'rooms generated with floor pattern');
  ok(rooms.json[0].number === '101', 'room numbering starts at 101');

  // R1: CSV import guests
  const guestsCsv = 'email,first_name,last_name,phone\nana@example.es,Ana,López,+34 600\nana@example.es,Ana,López,+34 600';
  const imported = await api(PMS, 'POST', `/hotels/${hotelId}/import/guests`, guestsCsv, {}, true);
  assertEq(imported.status, 201, 'guest CSV import');
  assertEq(imported.json.created, 1, 'guest import dedupes by email');
  assertEq(imported.json.skipped, 1, 'guest import skips duplicates');

  // R1: CSV import reservations
  const resCsv = [
    'guest_email,room_type_code,check_in,check_out,adults,children,channel',
    `ana@example.es,STD,${iso(0)},${iso(2)},2,0,direct`,
    `ana@example.es,STE,${iso(1)},${iso(3)},2,0,booking_com`
  ].join('\n');
  const importedRes = await api(PMS, 'POST', `/hotels/${hotelId}/import/reservations`, resCsv, {}, true);
  assertEq(importedRes.status, 201, 'reservation CSV import');
  assertEq(importedRes.json.created, 2, 'reservation import creates priced stays');
  const reservations = await api(PMS, 'GET', `/hotels/${hotelId}/reservations?from=${iso(-5)}&to=${iso(5)}`);
  const first = reservations.json[0];
  assertEq(first.totalCents, 20000, 'imported reservation priced by rate plan (2 nights x 100€)');

  // R1: folio with payments (deposits)
  const deposit = await api(PAYMENTS, 'POST', '/deposits', {
    reservationCode: first.code,
    hotelId,
    amountCents: 5000
  });
  assertEq(deposit.status, 201, 'deposit captured via mock PSP');
  const folio = await api(PMS, 'GET', `/reservations/${first.code}/folio`);
  assertEq(folio.json.paymentsTotalCents, 5000, 'folio shows deposit');
  assertEq(folio.json.balanceCents, 15000, 'folio balance = total - deposits');
  const depositsList = await api(PAYMENTS, 'GET', `/deposits/reservation/${first.code}`);
  assertEq(depositsList.json.length, 1, 'deposit listed per reservation');
  const refund = await api(PAYMENTS, 'POST', `/deposits/${depositsList.json[0].id}/refund`, { amountCents: 1000 });
  assertEq(refund.status, 200, 'partial deposit refund');

  // R1: Spanish invoicing with correlative series
  const inv1 = await api(FINANCE, 'POST', '/invoices', {
    reservationCode: first.code,
    issuerNif: 'B12345678',
    series: 'F'
  });
  assertEq(inv1.status, 201, 'invoice issued');
  ok(/^F-\d{4}-000001$/.test(inv1.json.number), `correlative number ${inv1.json.number}`);
  assertEq(inv1.json.base_cents, 20000, 'invoice base includes folio');
  assertEq(inv1.json.iva_cents, 2000, 'IVA 10%');
  const inv2 = await api(FINANCE, 'POST', '/invoices', {
    reservationCode: first.code,
    issuerNif: 'B12345678',
    series: 'F'
  });
  ok(/^F-\d{4}-000002$/.test(inv2.json.number), `series increments ${inv2.json.number}`);
  const print = await api(FINANCE, 'GET', `/invoices/${inv1.json.id}/print`);
  assertEq(print.status, 200, 'printable HTML view');
  ok(print.text.includes('FACTURA'), 'print view has legal header');
  const rect = await api(FINANCE, 'POST', `/invoices/${inv1.json.id}/rectifications`, { reason: 'Datos erróneos' });
  assertEq(rect.status, 201, 'rectification issued');
  assertEq(rect.json.rectification.base_cents, -20000, 'rectification negates base');
  const rectAgain = await api(FINANCE, 'POST', `/invoices/${inv1.json.id}/rectifications`, { reason: 'Duplicado' });
  assertEq(rectAgain.status, 404, 'double rectification rejected');
  const verify = await api(FINANCE, 'GET', `/invoices/${inv1.json.id}/verify`);
  assertEq(verify.json.valid, true, 'Verifactu chain valid after rectification');

  // R2: chain BI
  const chain = await api(BI, 'GET', `/chain/kpis?from=${iso(-5)}&to=${iso(5)}`);
  assertEq(chain.status, 200, 'chain kpis');
  ok(chain.json.hotelCount >= 1, `chain aggregates ${chain.json.hotelCount} hotels`);
  ok(Array.isArray(chain.json.perHotel), 'chain per-hotel breakdown');

  // R2: CRM campaigns + NPS
  const segment = await api(CRM, 'POST', `/hotels/${hotelId}/segments`, { name: `Seg ${Date.now()}` });
  assertEq(segment.status, 201, 'segment created');
  const campaign = await api(CRM, 'POST', '/campaigns', {
    hotelId,
    segmentId: segment.json.id,
    name: `Camp ${Date.now()}`,
    channel: 'email',
    subject: 'Hola',
    body: 'Hola {{guestFirstName}}'
  });
  assertEq(campaign.status, 201, 'campaign created');
  const sent = await api(CRM, 'POST', `/campaigns/${campaign.json.id}/send`, {});
  assertEq(sent.status, 200, 'campaign send respects marketing consent filter');
  const nps = await api(CRM, 'POST', '/surveys/nps', { hotelId, reservationCode: first.code, score: 10 });
  assertEq(nps.status, 201, 'nps survey recorded');
  const npsSummary = await api(CRM, 'GET', `/hotels/${hotelId}/nps`);
  assertEq(npsSummary.json.nps, 100, 'nps computed');

  // R2: chat guest <-> staff
  const chatMsg = await api(MESSAGING, 'POST', `/reservations/${first.code}/chat`, {
    body: '¿Puedo entrar antes de las 14h?',
    direction: 'guest_to_staff'
  });
  assertEq(chatMsg.status, 201, 'guest chat message');
  const chatStaff = await api(MESSAGING, 'POST', `/reservations/${first.code}/chat`, {
    body: 'Claro, la habitación estará lista a las 13h.',
    direction: 'staff_to_guest'
  });
  assertEq(chatStaff.status, 201, 'staff chat reply');
  const chatLog = await api(MESSAGING, 'GET', `/reservations/${first.code}/chat`);
  assertEq(chatLog.json.length, 2, 'chat thread persisted');

  // R2: upsells ordered from guest app post charge to folio
  const upsell = await api(CHECKIN, 'POST', `/hotels/${hotelId}/upsells`, {
    code: 'PARK',
    name: 'Parking',
    priceCents: 1800
  });
  assertEq(upsell.status, 201, 'upsell created');
  const order = await api(CHECKIN, 'POST', `/reservations/${first.code}/upsells/${upsell.json.id}/order`, {});
  assertEq(order.status, 201, 'upsell ordered and charged');
  const folioAfter = await api(PMS, 'GET', `/reservations/${first.code}/folio`);
  assertEq(folioAfter.json.chargesTotalCents, 1800, 'upsell charge in folio');

  // R3: preventive maintenance run
  const plan = await api(OPS, 'POST', `/hotels/${hotelId}/preventive-plans`, {
    asset: 'AC',
    title: 'Revisión filtros',
    everyDays: 30,
    nextDueAt: iso(-1)
  });
  assertEq(plan.status, 201, 'preventive plan created');
  const run = await api(OPS, 'POST', `/hotels/${hotelId}/preventive-plans/run`, {});
  assertEq(run.json.workOrdersCreated, 1, 'preventive run creates work order');
  const dueAfter = await api(OPS, 'GET', `/hotels/${hotelId}/preventive-plans/due`);
  assertEq(dueAfter.json.length, 0, 'plan rescheduled to future');

  // R3: global party across hotels
  const party = await api(PMS, 'GET', '/parties?q=ana@example.es');
  ok(party.json.length >= 1, 'party found by email');
  const partyDetail = await api(PMS, 'GET', `/parties/${party.json[0].id}`);
  ok(partyDetail.json.guestProfiles.length >= 1, 'party links guest profiles');
  ok(partyDetail.json.totalStays >= 2, `party aggregates stays (${partyDetail.json.totalStays})`);
  const loyalty = await api(CRM, 'GET', '/loyalty/consolidated?email=ana@example.es');
  assertEq(loyalty.status, 200, 'consolidated loyalty by email');

  console.log('\nSMOKE BUYER OK');
}

main().catch((err) => {
  console.error('FAIL', err);
  process.exit(1);
});
