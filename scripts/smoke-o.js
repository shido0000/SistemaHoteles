const PMS = 'http://localhost:3001';
const CM = 'http://localhost:3003';
const BI = 'http://localhost:3014';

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
    name: `O Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B22233344',
    city: 'Málaga',
    roomsPerFloor: 2,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 4, basePriceCents: 15000 }]
  });
  assertEq(onboarded.status, 201, 'hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;
  const rpList = await api(PMS, 'GET', `/hotels/${hotelId}/rate-plans`);
  const ratePlanId = rpList.json[0].id;

  // --- Dunning de crédito corporativo
  const account = await api(PMS, 'POST', `/hotels/${hotelId}/corporate-accounts`, {
    name: `Corp ${stamp}`,
    rateCode: 'CORP',
    paymentTermsDays: 30
  });
  assertEq(account.status, 201, 'corporate account created');
  const accountId = account.json.id;

  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `o${stamp}@example.com`,
    firstName: 'Elena',
    lastName: 'Vega',
    language: 'es'
  });
  const resPast = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    ratePlanId,
    checkIn: iso(-42),
    checkOut: iso(-40),
    adults: 2,
    channel: 'corporate',
    corporateAccountId: accountId
  });
  assertEq(resPast.status, 201, 'overdue corporate reservation created');
  assertEq(resPast.json.totalCents, 30000, 'overdue balance 300.00');

  const run1 = await api(PMS, 'POST', `/hotels/${hotelId}/corporate/ar-reminders/run`);
  assertEq(run1.status, 200, 'dunning run executed');
  assertEq(run1.json.created.length, 1, 'one reminder created');
  assertEq(run1.json.created[0].level, 1, 'reminder level 1 (31-60 days)');
  assertEq(run1.json.created[0].overdueCents, 30000, 'overdue 300.00');
  assertEq(run1.json.skipped.length, 0, 'nothing skipped');

  const run2 = await api(PMS, 'POST', `/hotels/${hotelId}/corporate/ar-reminders/run`);
  assertEq(run2.json.created.length, 0, 'second run dedupes');
  assertEq(run2.json.skipped.length, 1, 'pending reminder skipped');

  const list = await api(PMS, 'GET', `/hotels/${hotelId}/corporate/ar-reminders?status=pending`);
  assertEq(list.json.length, 1, 'one pending reminder listed');

  const sent = await api(PMS, 'POST', `/corporate/ar-reminders/${list.json[0].id}/send`);
  assertEq(sent.status, 200, 'reminder sent');
  assertEq(sent.json.status, 'sent', 'reminder status sent');

  const listSent = await api(PMS, 'GET', `/hotels/${hotelId}/corporate/ar-reminders?status=sent`);
  assertEq(listSent.json.length, 1, 'sent reminder listed');
  ok(listSent.json[0].sentAt !== null, 'sentAt recorded');

  // --- Posicionamiento en cadena
  const position = await api(BI, 'GET', `/chain/position/${hotelId}?from=${iso(-50)}&to=${iso(-10)}`);
  assertEq(position.status, 200, 'chain position loaded');
  ok(position.json.rank >= 1, `rank computed (${position.json.rank})`);
  ok(typeof position.json.revparIndexPct === 'number' && position.json.revparIndexPct > 0, `revpar index computed (${position.json.revparIndexPct})`);
  ok(Array.isArray(position.json.ranking) && position.json.ranking.length >= 1, 'ranking includes hotels');
  ok(position.json.ranking.some((h) => h.hotelId === hotelId), 'our hotel in ranking');

  // --- Liquidación de comisiones OTA
  const channel = await api(CM, 'POST', '/channels', {
    name: `OTA ${stamp}`,
    ota: 'booking_com',
    commissionPct: 15
  });
  assertEq(channel.status, 201, 'channel created');
  const channelId = channel.json.id;

  const booking = await api(CM, 'POST', `/webhooks/${channelId}/bookings`, {
    externalCode: `OTA-${stamp}`,
    hotelId,
    roomTypeId,
    checkIn: iso(6),
    checkOut: iso(8),
    adults: 2,
    amountCents: 20000,
    guest: {
      email: `o-ota-${stamp}@example.com`,
      firstName: 'Carla',
      lastName: 'Nito',
      language: 'es'
    }
  });
  assertEq(booking.status, 201, 'OTA booking ingested');
  assertEq(booking.json.commissionCents, 3000, 'commission 15% = 30.00');

  const report1 = await api(CM, 'GET', `/channels/${channelId}/commissions?from=${iso(-1)}&to=${iso(30)}`);
  assertEq(report1.status, 200, 'commissions report loaded');
  assertEq(report1.json.totals.commissionCents, 3000, 'report commission 30.00');
  assertEq(report1.json.totals.unsettledCommissionCents, 3000, 'unsettled 30.00');
  assertEq(report1.json.bookings[0].settledAt, null, 'booking not settled yet');

  const settle = await api(CM, 'POST', `/channels/${channelId}/commissions/settle`, {
    from: iso(-1),
    to: iso(30)
  });
  assertEq(settle.status, 200, 'settlement executed');
  assertEq(settle.json.settledCount, 1, 'one booking settled');
  assertEq(settle.json.settledCommissionCents, 3000, 'settled 30.00');

  const report2 = await api(CM, 'GET', `/channels/${channelId}/commissions?from=${iso(-1)}&to=${iso(30)}`);
  assertEq(report2.json.totals.unsettledCommissionCents, 0, 'nothing unsettled after settle');
  ok(report2.json.bookings[0].settledAt !== null, 'settledAt recorded');

  console.log('smoke-o OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
