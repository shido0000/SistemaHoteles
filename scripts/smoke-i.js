const PMS = 'http://localhost:3001';
const CM = 'http://localhost:3003';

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
  const from = iso(5);
  const to = iso(8);

  const onboarded = await api(PMS, 'POST', '/onboarding', {
    name: `I Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B99999999',
    city: 'Madrid',
    roomsPerFloor: 2,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 4, basePriceCents: 18000 }]
  });
  assertEq(onboarded.status, 201, 'hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;

  const channel = await api(CM, 'POST', '/channels', {
    name: `Booking I ${stamp}`,
    ota: 'booking_com',
    commissionPct: 15
  });
  assertEq(channel.status, 201, 'channel created');
  const channelId = channel.json.id;

  const listing = await api(CM, 'POST', '/listings', {
    channelId,
    hotelId,
    roomTypeId,
    externalCode: `STD-I-${stamp}`
  });
  assertEq(listing.status, 201, 'listing created');

  // --- Rate push (ARI) with commission-inflated sell price
  const push = await api(CM, 'POST', `/channels/${channelId}/push-rates`, {
    hotelId,
    roomTypeCode: 'STD',
    lines: [
      { date: iso(5), priceCents: 20000 },
      { date: iso(6), priceCents: 22000 },
      { date: iso(7), priceCents: 20000 }
    ]
  });
  assertEq(push.status, 201, 'rates pushed');
  assertEq(push.json.pushed, 3, 'three rates pushed');
  assertEq(push.json.sample.sellPriceCents, 23529, 'sell price includes 15% commission (20000 -> 23529)');

  const pushes = await api(CM, 'GET', `/channels/${channelId}/rate-pushes?from=${from}&to=${to}`);
  assertEq(pushes.status, 200, 'rate pushes listed');
  assertEq(pushes.json.length, 3, 'three pushes stored');
  const up6 = pushes.json.find((p) => p.date === iso(6));
  assertEq(up6.priceCents, 22000, 'pushed price stored');
  assertEq(up6.sellPriceCents, 25882, 'sell price 22000 -> 25882');

  // Upsert overwrites
  const repush = await api(CM, 'POST', `/channels/${channelId}/push-rates`, {
    hotelId,
    roomTypeCode: 'STD',
    lines: [{ date: iso(6), priceCents: 24000 }]
  });
  assertEq(repush.status, 201, 'rate repush accepted');
  const afterUpsert = await api(CM, 'GET', `/channels/${channelId}/rate-pushes?from=${from}&to=${to}`);
  assertEq(afterUpsert.json.length, 3, 'repush did not duplicate rows');
  const upd6 = afterUpsert.json.find((p) => p.date === iso(6));
  assertEq(upd6.priceCents, 24000, 'repush updated price');

  // --- Stop sell
  const close = await api(CM, 'POST', `/channels/${channelId}/stop-sell`, {
    roomTypeCode: 'STD',
    fromDate: iso(6),
    toDate: iso(6),
    action: 'close'
  });
  assertEq(close.status, 201, 'stop-sell close accepted');

  const stopList = await api(CM, 'GET', `/channels/${channelId}/stop-sell?from=${from}&to=${to}`);
  assertEq(stopList.status, 200, 'stop-sell list loaded');
  ok(stopList.json.some((s) => s.active && s.fromDate <= iso(6) && s.toDate >= iso(6)), 'active stop-sell covers target date');

  const avail = await api(CM, 'POST', `/channels/${channelId}/push-availability`, {
    hotelId,
    roomTypeId,
    hotelCode: `HI${stamp}`,
    roomTypeCode: 'STD',
    days: [
      { date: iso(5), available: 4, priceCents: 23529 },
      { date: iso(6), available: 4, priceCents: 23529 }
    ]
  });
  assertEq(avail.status, 200, 'push-availability with stop-sell');
  assertEq(avail.json.closedByStopSell, [iso(6)], 'closed date forced by stop-sell');

  const reopen = await api(CM, 'POST', `/channels/${channelId}/stop-sell`, {
    roomTypeCode: 'STD',
    fromDate: iso(6),
    toDate: iso(6),
    action: 'open'
  });
  assertEq(reopen.status, 201, 'stop-sell open accepted');
  const stopList2 = await api(CM, 'GET', `/channels/${channelId}/stop-sell?from=${from}&to=${to}`);
  ok(!stopList2.json.some((s) => s.active && s.fromDate <= iso(6) && s.toDate >= iso(6)), 'stop-sell deactivated on open');

  const avail2 = await api(CM, 'POST', `/channels/${channelId}/push-availability`, {
    hotelId,
    roomTypeId,
    hotelCode: `HI${stamp}`,
    roomTypeCode: 'STD',
    days: [{ date: iso(6), available: 4, priceCents: 23529 }]
  });
  assertEq(avail2.json.closedByStopSell, [], 'no closure after reopen');

  // --- Rate parity
  const calendar = await api(PMS, 'POST', `/hotels/${hotelId}/rate-calendar`, {
    roomTypeId,
    fromDate: from,
    toDate: iso(7),
    priceCents: 25000
  });
  assertEq(calendar.status, 201, 'rate calendar set');

  const parity = await api(CM, 'GET', `/parity?hotelId=${hotelId}&from=${from}&to=${to}`);
  assertEq(parity.status, 200, 'parity report loaded');
  ok(parity.json.ratesChecked >= 3, 'rates compared against direct price');
  ok(parity.json.violations.length > 0, 'parity violations detected (OTA sells below direct)');
  const v = parity.json.violations[0];
  assertEq(v.channelId, channelId, 'violation references channel');
  ok(v.sellPriceCents < v.directPriceCents, 'violation sell price below direct');
  assertEq(v.diffCents, v.sellPriceCents - v.directPriceCents, 'violation diff computed');

  // Raising OTA prices above direct clears violations
  await api(CM, 'POST', `/channels/${channelId}/push-rates`, {
    hotelId,
    roomTypeCode: 'STD',
    lines: [
      { date: iso(5), priceCents: 30000 },
      { date: iso(6), priceCents: 30000 },
      { date: iso(7), priceCents: 30000 }
    ]
  });
  const parity2 = await api(CM, 'GET', `/parity?hotelId=${hotelId}&from=${from}&to=${to}`);
  assertEq(parity2.json.violations.length, 0, 'no violations after repricing');

  console.log('smoke-i OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
