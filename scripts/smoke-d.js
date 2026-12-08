const PMS = 'http://localhost:3001';
const BOOKING = 'http://localhost:3002';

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
    name: `D Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B87654321',
    city: 'Barcelona',
    roomsPerFloor: 4,
    roomTypes: [
      { code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 4, basePriceCents: 10000 }
    ]
  });
  assertEq(onboarded.status, 201, 'D hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;

  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `d-${stamp}@example.es`,
    firstName: 'Dora',
    lastName: 'Smoke',
    language: 'es'
  });
  assertEq(guest.status, 201, 'D guest created');

  // --- Tape chart: rooms and day grid
  const chart = await api(PMS, 'GET', `/hotels/${hotelId}/tape-chart?from=${iso(1)}&to=${iso(4)}`);
  assertEq(chart.status, 200, 'tape chart loads');
  assertEq(chart.json.rooms.length, 4, 'tape chart lists all rooms');
  ok(Array.isArray(chart.json.days) && chart.json.days.length === 3, 'tape chart day grid');
  assertEq(chart.json.rooms[0].days[iso(1)], null, 'empty room day is free');

  // --- Reservation + room assignment + conflict
  const reservation = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: iso(1),
    checkOut: iso(4),
    adults: 2,
    children: 0,
    channel: 'group'
  });
  assertEq(reservation.status, 201, 'group-channel reservation created');
  const code = reservation.json.code;
  const firstRoomId = chart.json.rooms[0].id;
  const assigned = await api(PMS, 'POST', `/reservations/${code}/assign-room`, { roomId: firstRoomId });
  assertEq(assigned.status, 200, 'room assigned');
  assertEq(assigned.json.roomId, firstRoomId, 'assignment persisted');
  const chartAfter = await api(PMS, 'GET', `/hotels/${hotelId}/tape-chart?from=${iso(1)}&to=${iso(4)}`);
  assertEq(chartAfter.json.rooms[0].days[iso(1)].code, code, 'tape chart shows the stay');

  const overlapping = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: iso(2),
    checkOut: iso(3),
    adults: 2,
    children: 0,
    channel: 'direct'
  });
  assertEq(overlapping.status, 201, 'second reservation created');
  const conflict = await api(PMS, 'POST', `/reservations/${overlapping.json.code}/assign-room`, { roomId: firstRoomId });
  assertEq(conflict.status, 409, 'double room assignment rejected');

  // wrong room type rejected
  const wrongType = await api(PMS, 'POST', `/reservations/${code}/assign-room`, { roomId: '00000000-0000-0000-0000-000000000000' });
  assertEq(wrongType.status, 404, 'unknown room rejected');

  // --- Group block + rooming list + pickup + release
  const block = await api(PMS, 'POST', `/hotels/${hotelId}/group-blocks`, {
    name: `Congreso ${stamp}`,
    roomTypeId,
    fromDate: iso(10),
    toDate: iso(13),
    roomsBlocked: 2,
    cutoffDate: iso(5)
  });
  assertEq(block.status, 201, 'group block created');
  assertEq(block.json.pickup.roomsLeft, 2, 'block starts with full inventory');
  const blockId = block.json.id;

  const rooming = await api(PMS, 'POST', `/group-blocks/${blockId}/rooming-list`, {
    guests: [
      { email: `g1-${stamp}@example.es`, firstName: 'Grupo', lastName: 'Uno' },
      { email: `g2-${stamp}@example.es`, firstName: 'Grupo', lastName: 'Dos' },
      { email: `g3-${stamp}@example.es`, firstName: 'Grupo', lastName: 'Tres' }
    ]
  });
  assertEq(rooming.status, 201, 'rooming list processed');
  assertEq(rooming.json.created.length, 2, 'only blocked quota roomed');
  assertEq(rooming.json.errors.length, 1, 'overflow guest reported as error');
  assertEq(rooming.json.roomsLeft, 0, 'block full after rooming list');

  const blockDetail = await api(PMS, 'GET', `/group-blocks/${blockId}`);
  assertEq(blockDetail.json.pickup.roomsSold, 2, 'pickup counted');
  ok(blockDetail.json.roomingList.length === 2, 'rooming list returned');
  ok(blockDetail.json.pickup.revenueCents > 0, 'block revenue computed');

  const released = await api(PMS, 'POST', `/group-blocks/${blockId}/release`);
  assertEq(released.status, 200, 'block released after cutoff');
  const roomingAfterRelease = await api(PMS, 'POST', `/group-blocks/${blockId}/rooming-list`, {
    guests: [{ email: `g4-${stamp}@example.es`, firstName: 'Grupo', lastName: 'Cuatro' }]
  });
  assertEq(roomingAfterRelease.status, 409, 'rooming list blocked after release');

  // --- Waitlist: add, reject convert while full, convert after cancel
  const waitAdd = await api(PMS, 'POST', `/hotels/${hotelId}/waitlist`, {
    guestEmail: `wl-${stamp}@example.es`,
    guestName: 'Wanda Waitlist',
    checkIn: iso(1),
    checkOut: iso(4),
    roomTypeId
  });
  assertEq(waitAdd.status, 201, 'waitlist entry added');
  const waitId = waitAdd.json.id;

  // Hotel is full for iso(1)..iso(4): reservation + overlapping => 2 rooms of 4... make it full:
  const extra = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: iso(1),
    checkOut: iso(4),
    adults: 2,
    children: 0,
    channel: 'direct'
  });
  assertEq(extra.status, 201, 'third reservation (3/4 rooms)');
  const full = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: iso(1),
    checkOut: iso(4),
    adults: 2,
    children: 0,
    channel: 'direct'
  });
  assertEq(full.status, 201, 'fourth reservation (4/4 rooms full)');
  const soldOut = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: iso(1),
    checkOut: iso(4),
    adults: 2,
    children: 0,
    channel: 'direct'
  });
  assertEq(soldOut.status, 409, 'sold out rejected');
  const convertFull = await api(PMS, 'POST', `/waitlist/${waitId}/convert`, {});
  assertEq(convertFull.status, 409, 'waitlist convert rejected while sold out');

  await api(PMS, 'POST', `/reservations/${full.json.code}/cancel`, {});
  const converted = await api(PMS, 'POST', `/waitlist/${waitId}/convert`, {});
  assertEq(converted.status, 201, 'waitlist converted after cancellation');
  ok(String(converted.json.reservationCode).startsWith('RES-'), 'converted reservation code');
  const waitList = await api(PMS, 'GET', `/hotels/${hotelId}/waitlist?status=converted`);
  ok((waitList.json ?? []).some((w) => w.id === waitId && w.convertedCode === converted.json.reservationCode), 'waitlist entry marked converted');
  const convertAgain = await api(PMS, 'POST', `/waitlist/${waitId}/convert`, {});
  assertEq(convertAgain.status, 409, 'cannot convert twice');

  // --- Public waitlist via booking-engine (widget path)
  const publicWait = await api(BOOKING, 'POST', `/hotels/${hotelId}/waitlist`, {
    guestEmail: `wl2-${stamp}@example.es`,
    guestName: 'Public Wait',
    checkIn: iso(1),
    checkOut: iso(4),
    roomTypeId
  });
  assertEq(publicWait.status, 201, 'waitlist via booking-engine (public)');

  // --- Promo list endpoint for admin
  const promo = await api(BOOKING, 'POST', `/hotels/${hotelId}/promocodes`, { code: `D${stamp % 100000}`, pctOff: 5 });
  assertEq(promo.status, 201, 'promo created');
  const promoList = await api(BOOKING, 'GET', `/hotels/${hotelId}/promocodes`);
  ok((promoList.json ?? []).some((p) => p.code === promo.json.code), 'promo list for admin');

  console.log('\nSmoke Ronda D completed successfully');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
