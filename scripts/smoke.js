const BASE = 'http://localhost:3001';

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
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
  const health = await api('GET', '/healthz');
  assertEq(health.status, 200, 'healthz');

  const hotel = await api('POST', '/hotels', { name: 'Hotel Ciutat Vella', currency: 'EUR' });
  assertEq(hotel.status, 201, 'create hotel');
  const hotelId = hotel.json.id;

  const rt = await api('POST', `/hotels/${hotelId}/room-types`, { code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 2 });
  const roomTypeId = rt.json.id;
  await api('POST', `/hotels/${hotelId}/rooms`, { roomTypeId, number: '101', floor: 1 });
  await api('POST', `/hotels/${hotelId}/rooms`, { roomTypeId, number: '102', floor: 1 });

  const rp = await api('POST', `/hotels/${hotelId}/rate-plans`, { roomTypeId, code: 'BAR', name: 'Best Available', basePriceCents: 15000 });
  const ratePlanId = rp.json.id;

  const guest = await api('POST', `/hotels/${hotelId}/guests`, { email: 'ana@example.com', firstName: 'Ana', lastName: 'Garcia', language: 'es' });
  const guestId = guest.json.id;

  const avail = await api('GET', `/hotels/${hotelId}/availability?from=2026-04-10&to=2026-04-13`);
  assertEq(avail.json.roomTypes[0].nights.map((n) => n.available), [2, 2, 2], 'initial availability 2/2/2');

  const res1 = await api('POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId, checkIn: '2026-04-10', checkOut: '2026-04-13', adults: 2, channel: 'direct'
  });
  assertEq(res1.status, 201, 'create reservation 1');
  assertEq(res1.json.totalCents, 45000, 'quote 3 nights x 150.00 EUR');
  const code1 = res1.json.code;

  const res2 = await api('POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, checkIn: '2026-04-10', checkOut: '2026-04-13', channel: 'walk_in'
  });
  assertEq(res2.status, 201, 'create reservation 2 (last room)');

  const res3 = await api('POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, checkIn: '2026-04-10', checkOut: '2026-04-13', channel: 'direct'
  });
  assertEq(res3.status, 409, 'overbooking rejected with 409');

  const checkin = await api('POST', `/reservations/${code1}/check-in`, {});
  assertEq(checkin.status, 200, 'check-in auto-assigns room');
  assertEq(checkin.json.status, 'checked_in', 'status checked_in');

  const charge = await api('POST', `/reservations/${code1}/charges`, { description: 'Cava de bienvenida', amountCents: 2500 });
  assertEq(charge.status, 201, 'post charge to folio');

  const detail = await api('GET', `/reservations/${code1}`);
  assertEq(detail.json.charges.length, 1, 'folio has 1 charge');

  const checkout = await api('POST', `/reservations/${code1}/check-out`, {});
  assertEq(checkout.json.status, 'checked_out', 'check-out');

  const cancel = await api('POST', `/reservations/${res2.json.code}/cancel`, {});
  assertEq(cancel.json.status, 'cancelled', 'cancel reservation 2');

  const availAfter = await api('GET', `/hotels/${hotelId}/availability?from=2026-04-10&to=2026-04-13`);
  assertEq(availAfter.json.roomTypes[0].nights.map((n) => n.available), [2, 2, 2], 'availability restored after checkout+cancel');

  const events = await api('GET', '/events?limit=10');
  const types = events.json.map((e) => e.type);
  for (const expected of ['reservation.created', 'reservation.checked_in', 'charge.posted', 'reservation.checked_out', 'reservation.cancelled']) {
    if (!types.includes(expected)) {
      console.error(`FAIL events: missing ${expected}, got ${types.join(', ')}`);
      process.exit(1);
    }
  }
  console.log('ok - outbox events emitted for full lifecycle');

  console.log('SMOKE OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
