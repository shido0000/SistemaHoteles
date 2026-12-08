const PMS = 'http://localhost:3001';
const BE = 'http://localhost:3002';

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
    name: `M Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B44455566',
    city: 'Valencia',
    roomsPerFloor: 2,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 4, basePriceCents: 15000 }]
  });
  assertEq(onboarded.status, 201, 'hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;
  const rpList = await api(PMS, 'GET', `/hotels/${hotelId}/rate-plans`);
  const ratePlanId = rpList.json[0].id;

  const q0 = await api(BE, 'GET', `/quote?hotelId=${hotelId}&from=${iso(10)}&to=${iso(11)}`);
  assertEq(q0.status, 200, 'quote loaded');
  const quote0 = q0.json.quotes.find((q) => q.roomTypeId === roomTypeId);
  assertEq(quote0.bookable, true, 'one-night stay bookable without restrictions');
  assertEq(quote0.restriction, null, 'no restriction reported');

  const rMin = await api(PMS, 'POST', `/hotels/${hotelId}/restrictions`, {
    roomTypeId,
    fromDate: iso(10),
    toDate: iso(12),
    minStay: 3
  });
  assertEq(rMin.status, 201, 'min-stay restriction created');

  const q1 = await api(BE, 'GET', `/quote?hotelId=${hotelId}&from=${iso(12)}&to=${iso(13)}`);
  const quote1 = q1.json.quotes.find((q) => q.roomTypeId === roomTypeId);
  assertEq(quote1.bookable, false, 'one-night stay blocked by min stay');
  assertEq(quote1.restriction.code, 'min_stay', 'restriction code min_stay');
  assertEq(quote1.restriction.minStay, 3, 'min stay of 3 reported');

  const q2 = await api(BE, 'GET', `/quote?hotelId=${hotelId}&from=${iso(12)}&to=${iso(15)}`);
  const quote2 = q2.json.quotes.find((q) => q.roomTypeId === roomTypeId);
  assertEq(quote2.bookable, true, 'three-night stay satisfies min stay');

  const rCta = await api(PMS, 'POST', `/hotels/${hotelId}/restrictions`, {
    roomTypeId,
    fromDate: iso(20),
    toDate: iso(20),
    closedToArrival: true
  });
  assertEq(rCta.status, 201, 'CTA restriction created');

  const q3 = await api(BE, 'GET', `/quote?hotelId=${hotelId}&from=${iso(20)}&to=${iso(21)}`);
  const quote3 = q3.json.quotes.find((q) => q.roomTypeId === roomTypeId);
  assertEq(quote3.bookable, false, 'arrival on closed date blocked');
  assertEq(quote3.restriction.code, 'closed_to_arrival', 'restriction code closed_to_arrival');

  const q4 = await api(BE, 'GET', `/quote?hotelId=${hotelId}&from=${iso(21)}&to=${iso(22)}`);
  const quote4 = q4.json.quotes.find((q) => q.roomTypeId === roomTypeId);
  assertEq(quote4.bookable, true, 'arrival next day bookable');

  const rCtd = await api(PMS, 'POST', `/hotels/${hotelId}/restrictions`, {
    roomTypeId,
    fromDate: iso(25),
    toDate: iso(25),
    closedToDeparture: true
  });
  assertEq(rCtd.status, 201, 'CTD restriction created');

  const q5 = await api(BE, 'GET', `/quote?hotelId=${hotelId}&from=${iso(24)}&to=${iso(25)}`);
  const quote5 = q5.json.quotes.find((q) => q.roomTypeId === roomTypeId);
  assertEq(quote5.bookable, false, 'departure on closed date blocked');
  assertEq(quote5.restriction.code, 'closed_to_departure', 'restriction code closed_to_departure');

  const q6 = await api(BE, 'GET', `/quote?hotelId=${hotelId}&from=${iso(24)}&to=${iso(26)}`);
  const quote6 = q6.json.quotes.find((q) => q.roomTypeId === roomTypeId);
  assertEq(quote6.bookable, true, 'departure after closed date bookable');

  const list = await api(PMS, 'GET', `/hotels/${hotelId}/restrictions?from=${iso(10)}&to=${iso(26)}`);
  assertEq(list.status, 200, 'restriction list loaded');
  assertEq(list.json.length, 3, 'three restrictions listed');

  const del = await api(PMS, 'DELETE', `/restrictions/${rMin.json.id}`);
  assertEq(del.status, 200, 'restriction deleted');
  const list2 = await api(PMS, 'GET', `/hotels/${hotelId}/restrictions?from=${iso(10)}&to=${iso(26)}`);
  assertEq(list2.json.length, 2, 'two restrictions left');

  const wl = await api(PMS, 'POST', `/hotels/${hotelId}/waitlist`, {
    roomTypeId,
    guestEmail: `m-wait-${stamp}@example.com`,
    guestName: 'Ana Espera',
    checkIn: iso(30),
    checkOut: iso(32)
  });
  assertEq(wl.status, 201, 'waitlist entry created');

  const m1 = await api(PMS, 'GET', `/hotels/${hotelId}/waitlist/matches`);
  assertEq(m1.status, 200, 'waitlist matches loaded');
  const match1 = m1.json.matches.find((m) => m.id === wl.json.id);
  ok(match1, 'waiting entry in matches');
  assertEq(match1.available, true, 'entry available with empty hotel');
  assertEq(match1.roomsAvailable, 4, 'four rooms available');
  assertEq(m1.json.matchable, 1, 'one matchable entry');

  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `m${stamp}@example.com`,
    firstName: 'Luis',
    lastName: 'Full',
    language: 'es'
  });
  for (let i = 0; i < 4; i++) {
    const res = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
      guestId: guest.json.id,
      roomTypeId,
      ratePlanId,
      checkIn: iso(30),
      checkOut: iso(32),
      adults: 2,
      channel: 'direct'
    });
    assertEq(res.status, 201, `filler reservation ${i + 1}/4`);
  }

  const m2 = await api(PMS, 'GET', `/hotels/${hotelId}/waitlist/matches`);
  const match2 = m2.json.matches.find((m) => m.id === wl.json.id);
  assertEq(match2.available, false, 'entry not available when sold out');
  assertEq(match2.roomsAvailable, 0, 'zero rooms available');
  assertEq(m2.json.matchable, 0, 'no matchable entries');

  console.log('smoke-m OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
