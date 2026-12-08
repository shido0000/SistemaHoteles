const PMS = 'http://localhost:3001';
const FNB = 'http://localhost:3007';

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
    name: `E Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B12345678',
    city: 'Barcelona',
    roomsPerFloor: 4,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 4, basePriceCents: 20000 }]
  });
  assertEq(onboarded.status, 201, 'E hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;

  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `corp-${stamp}@example.es`,
    firstName: 'Carla',
    lastName: 'Corporativa',
    language: 'es'
  });
  assertEq(guest.status, 201, 'E guest created');

  // --- Corporate account with negotiated rate + credit line
  const account = await api(PMS, 'POST', `/hotels/${hotelId}/corporate-accounts`, {
    name: `Acme Corp ${stamp}`,
    taxId: 'A66666666',
    rateCode: 'CORP',
    discountPct: 10,
    creditLimitCents: 100000,
    paymentTermsDays: 30
  });
  assertEq(account.status, 201, 'corporate account created');
  assertEq(account.json.discountPct, 10, 'corporate discount stored');
  const accountId = account.json.id;

  // Reservation with corporate rate: 3 nights x 20000 = 60000 -> 10% off = 54000
  const corpRes = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: iso(1),
    checkOut: iso(4),
    adults: 1,
    children: 0,
    channel: 'corporate',
    corporateAccountId: accountId
  });
  assertEq(corpRes.status, 201, 'corporate reservation created');
  assertEq(corpRes.json.totalCents, 54000, 'negotiated rate applied (10% off)');
  assertEq(corpRes.json.corporateAccountId, accountId, 'corporate account linked');

  // Second corporate reservation pushes exposure over the 50000 credit limit
  const overLimit = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: iso(10),
    checkOut: iso(13),
    adults: 1,
    children: 0,
    channel: 'corporate',
    corporateAccountId: accountId
  });
  assertEq(overLimit.status, 409, 'credit limit exceeded rejected');

  // Without corporate account the same stay is full rate
  const retailRes = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: iso(10),
    checkOut: iso(13),
    adults: 1,
    children: 0,
    channel: 'direct'
  });
  assertEq(retailRes.status, 201, 'retail reservation created');
  assertEq(retailRes.json.totalCents, 60000, 'retail rate without discount');

  // --- Group block with master folio
  const block = await api(PMS, 'POST', `/hotels/${hotelId}/group-blocks`, {
    name: `Convencion ${stamp}`,
    roomTypeId,
    fromDate: iso(20),
    toDate: iso(22),
    roomsBlocked: 2,
    cutoffDate: iso(15),
    corporateAccountId: accountId
  });
  assertEq(block.status, 201, 'group block with corporate account created');
  assertEq(block.json.corporateAccountId, accountId, 'block linked to account');
  const blockId = block.json.id;

  const rooming = await api(PMS, 'POST', `/group-blocks/${blockId}/rooming-list`, {
    guests: [
      { email: `m1-${stamp}@example.es`, firstName: 'Marta', lastName: 'Uno' },
      { email: `m2-${stamp}@example.es`, firstName: 'Miguel', lastName: 'Dos' }
    ]
  });
  assertEq(rooming.status, 201, 'rooming list processed');
  assertEq(rooming.json.created.length, 2, 'two group reservations created');

  // Master folio: manual charge for meeting room
  const charge = await api(PMS, 'POST', `/group-blocks/${blockId}/master-folio/charges`, {
    description: 'Alquiler sala plenaria + AV',
    amountCents: 45000
  });
  assertEq(charge.status, 201, 'master folio charge posted');

  // Check-out of the first group reservation routing its folio to the master
  const code1 = rooming.json.created[0];
  await api(PMS, 'POST', `/reservations/${code1}/check-in`, {});
  const checkout = await api(PMS, 'POST', `/reservations/${code1}/check-out`, { routeToMaster: true });
  assertEq(checkout.status, 200, 'checkout with routeToMaster');
  ok(checkout.json.routedToMasterCents > 0, 'folio routed to master');
  assertEq(checkout.json.routedToMasterCents, 40000, 'routed amount equals 2 nights');

  // Checkout of a reservation without a block cannot route
  await api(PMS, 'POST', `/reservations/${retailRes.json.code}/check-in`, {});
  const noBlock = await api(PMS, 'POST', `/reservations/${retailRes.json.code}/check-out`, { routeToMaster: true });
  assertEq(noBlock.status, 400, 'routeToMaster without block rejected');

  const folio = await api(PMS, 'GET', `/group-blocks/${blockId}/master-folio`);
  assertEq(folio.status, 200, 'master folio loaded');
  assertEq(folio.json.balanceCents, 85000, 'master folio balance = 45000 + 40000');

  const payment = await api(PMS, 'POST', `/group-blocks/${blockId}/master-folio/payments`, {
    amountCents: 25000,
    method: 'transfer'
  });
  assertEq(payment.status, 201, 'master folio payment received');
  assertEq(payment.json.remainingCents, 60000, 'remaining balance after payment');

  const overpay = await api(PMS, 'POST', `/group-blocks/${blockId}/master-folio/payments`, {
    amountCents: 999999
  });
  assertEq(overpay.status, 409, 'payment above balance rejected');

  // --- AR aging buckets
  const aging = await api(PMS, 'GET', `/hotels/${hotelId}/corporate/ar-aging`);
  assertEq(aging.status, 200, 'ar aging loaded');
  const acme = aging.json.find((a) => a.accountId === accountId);
  ok(acme, 'account present in aging');
  ok(acme.exposureCents > 0, 'exposure computed');

  // --- Auto-release of expired blocks
  const expired = await api(PMS, 'POST', `/hotels/${hotelId}/group-blocks`, {
    name: `Expirado ${stamp}`,
    roomTypeId,
    fromDate: iso(-5),
    toDate: iso(-3),
    roomsBlocked: 1,
    cutoffDate: iso(-1)
  });
  assertEq(expired.status, 201, 'expired-cutoff block created');
  const sweep = await api(PMS, 'POST', `/hotels/${hotelId}/group-blocks/auto-release`);
  assertEq(sweep.status, 200, 'auto-release ran');
  ok(sweep.json.ids.includes(expired.json.id), 'expired block released');
  const lateRooming = await api(PMS, 'POST', `/group-blocks/${expired.json.id}/rooming-list`, {
    guests: [{ email: `late-${stamp}@example.es`, firstName: 'Tarde', lastName: 'Uno' }]
  });
  assertEq(lateRooming.status, 409, 'rooming list after release rejected');

  // --- Purchasing: supplier -> PO -> goods receipt -> stock
  const supplier = await api(FNB, 'POST', `/hotels/${hotelId}/suppliers`, {
    name: `Distribuciones BCN ${stamp}`,
    taxId: 'B88888888',
    email: `proveedor-${stamp}@example.es`
  });
  assertEq(supplier.status, 201, 'supplier created');

  const po = await api(FNB, 'POST', `/hotels/${hotelId}/purchase-orders`, {
    supplierId: supplier.json.id,
    lines: [
      { ingredient: 'tomate', qty: 20, unit: 'kg', unitCostCents: 250 },
      { ingredient: 'aceite oliva', qty: 10, unit: 'l', unitCostCents: 800 }
    ]
  });
  assertEq(po.status, 201, 'purchase order created');
  assertEq(po.json.total_cents, 13000, 'purchase order total computed');
  const poId = po.json.id;

  const receive = await api(FNB, 'POST', `/purchase-orders/${poId}/receive`);
  assertEq(receive.status, 200, 'goods received');
  assertEq(receive.json.linesReceived, 2, 'two lines received');

  const reReceive = await api(FNB, 'POST', `/purchase-orders/${poId}/receive`);
  assertEq(reReceive.status, 409, 'double goods receipt rejected');

  const levels = await api(FNB, 'GET', `/hotels/${hotelId}/stock/levels`);
  assertEq(levels.status, 200, 'stock levels loaded');
  const tomato = levels.json.find((l) => l.ingredient === 'tomate');
  ok(tomato && Number(tomato.onHand) === 20, 'tomato on hand after receipt (got ' + (tomato && tomato.onHand) + ')');

  const poDetail = await api(FNB, 'GET', `/purchase-orders/${poId}`);
  assertEq(poDetail.json.status, 'received', 'purchase order marked received');
  assertEq(poDetail.json.lines.length, 2, 'purchase order lines listed');

  console.log('Smoke Ronda E completed successfully');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
