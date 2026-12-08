const FIN = 'http://localhost:3012';
const OPS = 'http://localhost:3006';
const CM = 'http://localhost:3003';
const PMS = 'http://localhost:3001';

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
    name: `G Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B77777777',
    city: 'Barcelona',
    roomsPerFloor: 2,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 2, basePriceCents: 15000 }]
  });
  assertEq(onboarded.status, 201, 'G hotel onboarded');
  const hotelId = onboarded.json.hotel.id;

  // --- Budgets (finance)
  const budget = await api(FIN, 'POST', `/hotels/${hotelId}/budgets`, {
    year,
    lines: [
      { month: 1, department: 'rooms', revenueCents: 1000000, costCents: 300000 },
      { month: 2, department: 'rooms', revenueCents: 1200000, costCents: 350000 },
      { month: 1, department: 'fnb', revenueCents: 400000, costCents: 180000 }
    ]
  });
  assertEq(budget.status, 201, 'budget created');
  assertEq(budget.json.lines, 3, 'three budget lines stored');

  const budgetList = await api(FIN, 'GET', `/hotels/${hotelId}/budgets?year=${year}`);
  assertEq(budgetList.json.length, 3, 'budget list by year');

  // Upsert overwrites the same month+department
  const update = await api(FIN, 'POST', `/hotels/${hotelId}/budgets`, {
    year,
    lines: [{ month: 1, department: 'rooms', revenueCents: 1100000, costCents: 300000 }]
  });
  assertEq(update.status, 201, 'budget upsert accepted');
  const afterUpsert = await api(FIN, 'GET', `/hotels/${hotelId}/budgets?year=${year}`);
  assertEq(afterUpsert.json.length, 3, 'upsert did not duplicate lines');
  const janRooms = afterUpsert.json.find((b) => b.month === 1 && b.department === 'rooms');
  assertEq(janRooms.revenueCents, 1100000, 'upsert updated revenue');

  // Actuals from journal
  const journal = await api(FIN, 'POST', `/hotels/${hotelId}/journal`, {
    entryDate: `${year}-01-15`,
    department: 'rooms',
    concept: 'Habitaciones enero',
    revenueCents: 900000,
    costCents: 250000
  });
  assertEq(journal.status, 201, 'journal entry posted');

  const bva = await api(FIN, 'GET', `/hotels/${hotelId}/budget-vs-actual?year=${year}`);
  assertEq(bva.status, 200, 'budget vs actual loaded');
  assertEq(bva.json.months.length, 3, 'three budget-vs-actual lines');
  const janRoomsBva = bva.json.months.find((m) => m.month === 1 && m.department === 'rooms');
  assertEq(janRoomsBva.budgetRevenueCents, 1100000, 'budget revenue correct');
  assertEq(janRoomsBva.actualRevenueCents, 900000, 'actual revenue from journal');
  assertEq(janRoomsBva.revenueVarianceCents, -200000, 'revenue variance computed');
  assertEq(bva.json.totals.budgetRevenueCents, 2700000, 'totals budget revenue');
  assertEq(bva.json.totals.actualRevenueCents, 900000, 'totals actual revenue');

  // --- Assets (ops)
  const asset = await api(OPS, 'POST', `/hotels/${hotelId}/assets`, {
    name: 'Ascensor principal',
    category: 'equipamiento',
    location: ' Lobby',
    purchaseDate: '2022-03-01',
    purchaseCostCents: 4500000,
    warrantyUntil: iso(200)
  });
  assertEq(asset.status, 201, 'asset created');
  const assetId = asset.json.id;

  const assetList = await api(OPS, 'GET', `/hotels/${hotelId}/assets?category=equipamiento`);
  ok(assetList.json.some((a) => a.id === assetId), 'asset in filtered list');

  const wo1 = await api(OPS, 'POST', '/work-orders', {
    hotelId,
    assetId,
    area: 'mantenimiento',
    title: 'Cambio de cabrestante'
  });
  assertEq(wo1.status, 201, 'work order with asset created');
  const done1 = await api(OPS, 'POST', `/work-orders/${wo1.json.id}/complete`, { costCents: 120000 });
  assertEq(done1.status, 200, 'work order completed with cost');

  const wo2 = await api(OPS, 'POST', '/work-orders', {
    hotelId,
    assetId,
    area: 'mantenimiento',
    title: 'Revision semestral'
  });
  await api(OPS, 'POST', `/work-orders/${wo2.json.id}/complete`, { costCents: 30000 });

  const detail = await api(OPS, 'GET', `/assets/${assetId}`);
  assertEq(detail.status, 200, 'asset detail loaded');
  assertEq(detail.json.workOrders.length, 2, 'work order history');
  assertEq(detail.json.maintenanceCostCents, 150000, 'maintenance cost accumulated');

  const retire = await api(OPS, 'POST', `/assets/${assetId}/retire`);
  assertEq(retire.status, 200, 'asset retired');
  const woOnRetired = await api(OPS, 'POST', '/work-orders', {
    hotelId,
    assetId,
    area: 'mantenimiento',
    title: 'No deberia crearse'
  });
  assertEq(woOnRetired.status, 400, 'work order on retired asset rejected');

  // --- OTA commissions (channel-manager)
  const channel = await api(CM, 'POST', '/channels', {
    name: `Booking G ${stamp}`,
    ota: 'booking_com',
    commissionPct: 15
  });
  assertEq(channel.status, 201, 'channel with commission created');
  assertEq(channel.json.commissionPct, 15, 'commission stored');
  const channelId = channel.json.id;

  const roomTypes = await api(PMS, 'GET', `/hotels/${hotelId}/room-types`);
  const roomTypeId = roomTypes.json[0].id;

  const webhook = await api(CM, 'POST', `/webhooks/${channelId}/bookings`, {
    externalCode: `BKG-${stamp}`,
    hotelId,
    roomTypeId,
    checkIn: iso(10),
    checkOut: iso(12),
    adults: 2,
    children: 0,
    amountCents: 20000,
    guest: { email: `ota-${stamp}@example.es`, firstName: 'Ota', lastName: 'Guest' }
  });
  assertEq(webhook.status, 201, 'OTA webhook booking created');
  assertEq(webhook.json.commissionCents, 3000, 'commission 15% of 20000');

  const dup = await api(CM, 'POST', `/webhooks/${channelId}/bookings`, {
    externalCode: `BKG-${stamp}`,
    hotelId,
    roomTypeId,
    checkIn: iso(10),
    checkOut: iso(12),
    adults: 2,
    children: 0,
    amountCents: 20000,
    guest: { email: `ota-${stamp}@example.es`, firstName: 'Ota', lastName: 'Guest' }
  });
  assertEq(dup.status, 200, 'duplicate webhook ignored');
  assertEq(dup.json.status, 'duplicate_ignored', 'duplicate status');

  const commissions = await api(CM, 'GET', `/channels/${channelId}/commissions?from=${iso(0)}&to=${iso(30)}`);
  assertEq(commissions.status, 200, 'commissions report loaded');
  assertEq(commissions.json.totals.bookings, 1, 'one commissioned booking');
  assertEq(commissions.json.totals.amountCents, 20000, 'total amount');
  assertEq(commissions.json.totals.commissionCents, 3000, 'total commission');

  const patch = await api(CM, 'PATCH', `/channels/${channelId}`, { commissionPct: 18 });
  assertEq(patch.status, 200, 'commission updated');
  assertEq(patch.json.commissionPct, 18, 'commission pct changed');

  console.log('Smoke Ronda G completed successfully');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
