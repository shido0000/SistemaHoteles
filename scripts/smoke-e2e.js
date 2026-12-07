const PMS = 'http://localhost:3001';
const BE = 'http://localhost:3002';
const CM = 'http://localhost:3003';

async function api(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

function assertEq(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error(`FAIL ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    process.exit(1);
  }
  console.log(`ok - ${label}`);
}

async function main() {
  const hotel = await api(PMS, 'POST', '/hotels', { name: 'Hotel Eixample' });
  const hotelId = hotel.json.id;
  const rt = await api(PMS, 'POST', `/hotels/${hotelId}/room-types`, { code: 'SUP', name: 'Superior', maxOccupancy: 3, totalRooms: 3 });
  const roomTypeId = rt.json.id;
  await api(PMS, 'POST', `/hotels/${hotelId}/rate-plans`, { roomTypeId, code: 'BAR', name: 'Best Available', basePriceCents: 21000 });

  const quote = await api(BE, 'GET', `/quote?hotelId=${hotelId}&from=2026-06-01&to=2026-06-03`);
  assertEq(quote.status, 200, 'booking-engine /quote');
  assertEq(quote.json.quotes[0].bookable, true, 'quote bookable');
  assertEq(quote.json.quotes[0].quote.subtotalCents, 42000, 'quote 2 nights x 210.00 EUR');

  const booking = await api(BE, 'POST', '/bookings', {
    hotelId, roomTypeId, checkIn: '2026-06-01', checkOut: '2026-06-03',
    guest: { email: 'john@example.co.uk', firstName: 'John', lastName: 'Smith', language: 'en' }
  });
  assertEq(booking.status, 201, 'booking-engine creates reservation via PMS');
  assertEq(booking.json.totalCents, 42000, 'direct booking total');

  const channel = await api(CM, 'POST', '/channels', { name: 'Booking.com', ota: 'booking_com' });
  const channelId = channel.json.id;

  const externalCode = `BKG-${Date.now()}`;
  const webhook = await api(CM, 'POST', `/webhooks/${channelId}/bookings`, {
    externalCode, hotelId, roomTypeId, checkIn: '2026-06-01', checkOut: '2026-06-03',
    guest: { email: 'marie@example.fr', firstName: 'Marie', lastName: 'Dubois', language: 'fr' }
  });
  assertEq(webhook.status, 201, 'OTA webhook creates reservation in PMS');

  const dup = await api(CM, 'POST', `/webhooks/${channelId}/bookings`, {
    externalCode, hotelId, roomTypeId, checkIn: '2026-06-01', checkOut: '2026-06-03',
    guest: { email: 'marie@example.fr', firstName: 'Marie', lastName: 'Dubois' }
  });
  assertEq(dup.json.status, 'duplicate_ignored', 'OTA duplicate webhook ignored');

  const pmsRes = await api(PMS, 'GET', `/reservations/${webhook.json.pmsReservationCode}`);
  assertEq(pmsRes.json.channel, 'booking_com', 'reservation tagged with OTA channel');

  const avail = await api(PMS, 'GET', `/hotels/${hotelId}/availability?from=2026-06-01&to=2026-06-03`);
  assertEq(avail.json.roomTypes[0].nights.map((n) => n.available), [1, 1], 'availability reflects direct + OTA bookings');

  console.log('E2E OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
