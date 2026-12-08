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

function nextWeekendSaturday() {
  const d = new Date();
  const offset = (6 - d.getUTCDay() + 7) % 7 || 7;
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

async function main() {
  const stamp = Date.now();

  const onboarded = await api(PMS, 'POST', '/onboarding', {
    name: `F Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B55555555',
    city: 'Barcelona',
    roomsPerFloor: 4,
    roomTypes: [{ code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 4, basePriceCents: 20000 }]
  });
  assertEq(onboarded.status, 201, 'F hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;

  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `f-${stamp}@example.es`,
    firstName: 'Fran',
    lastName: 'Recepcion',
    language: 'es'
  });
  assertEq(guest.status, 201, 'F guest created');

  // --- Rate calendar: weekend pricing
  const sat = nextWeekendSaturday();
  const sunDate = new Date(`${sat}T00:00:00Z`);
  sunDate.setUTCDate(sunDate.getUTCDate() + 1);
  const sunIso = sunDate.toISOString().slice(0, 10);
  const weekend = await api(PMS, 'POST', `/hotels/${hotelId}/rate-calendar`, {
    roomTypeId,
    fromDate: sat,
    toDate: sunIso,
    priceCents: 30000
  });
  assertEq(weekend.status, 201, 'weekend rate calendar created');
  assertEq(weekend.json.created, 2, 'two weekend dates priced');

  const calList = await api(PMS, 'GET', `/hotels/${hotelId}/rate-calendar?roomTypeId=${roomTypeId}&from=${sat}&to=${sunIso}`);
  assertEq(calList.json.length, 2, 'rate calendar listed');
  assertEq(calList.json[0].priceCents, 30000, 'calendar price stored');

  // Quote for a stay covering Fri->Mon: Fri 20000 + Sat 30000 + Sun 30000 = 80000
  const friDate = new Date(`${sat}T00:00:00Z`);
  friDate.setUTCDate(friDate.getUTCDate() - 1);
  const friIso = friDate.toISOString().slice(0, 10);
  const monDate = new Date(`${sunIso}T00:00:00Z`);
  monDate.setUTCDate(monDate.getUTCDate() + 1);
  const monIso = monDate.toISOString().slice(0, 10);
  const quote = await api(BOOKING, 'GET', `/quote?hotelId=${hotelId}&from=${friIso}&to=${monIso}&roomTypeId=${roomTypeId}`);
  assertEq(quote.status, 200, 'quote loads');
  const weekendQuote = quote.json.quotes.find((q) => q.roomTypeId === roomTypeId);
  ok(weekendQuote, 'weekend quote present');
  assertEq(weekendQuote.quote.subtotalCents, 80000, 'weekend pricing in quote (80000)');

  // Weekday-only quote stays at BAR
  const quoteWd = await api(BOOKING, 'GET', `/quote?hotelId=${hotelId}&from=${iso(30)}&to=${iso(32)}&roomTypeId=${roomTypeId}`);
  const wdQuote = quoteWd.json.quotes.find((q) => q.roomTypeId === roomTypeId);
  assertEq(wdQuote.quote.subtotalCents, 40000, 'weekday pricing unchanged (40000)');

  // Reservation created over the weekend uses calendar price
  const weekendRes = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: sat,
    checkOut: sunIso,
    adults: 2,
    children: 0,
    channel: 'direct'
  });
  assertEq(weekendRes.status, 201, 'weekend reservation created');
  assertEq(weekendRes.json.totalCents, 30000, 'reservation priced from calendar (30000)');

  // --- Room move
  const rooms = await api(PMS, 'GET', `/hotels/${hotelId}/rooms`);
  const typeRooms = rooms.json.filter((r) => r.room_type_id === roomTypeId);
  ok(typeRooms.length >= 2, 'two rooms available for move test');
  const res2 = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: iso(1),
    checkOut: iso(3),
    adults: 2,
    children: 0,
    channel: 'direct'
  });
  assertEq(res2.status, 201, 'second reservation created');
  const checkin = await api(PMS, 'POST', `/reservations/${res2.json.code}/check-in`, {});
  assertEq(checkin.status, 200, 'reservation checked in');
  const assignedRoomId = checkin.json.roomId;

  const otherRoom = typeRooms.find((r) => r.id !== assignedRoomId).id;
  const move = await api(PMS, 'POST', `/reservations/${res2.json.code}/room-move`, { toRoomId: otherRoom });
  assertEq(move.status, 200, 'room move done');
  assertEq(move.json.fromRoomId, assignedRoomId, 'room move trace');

  const roomsAfter = await api(PMS, 'GET', `/hotels/${hotelId}/rooms`);
  const oldRoom = roomsAfter.json.find((r) => r.id === assignedRoomId);
  ok(oldRoom.status === 'dirty', 'old room left dirty');

  // Overlapping stay checked into a third room; moving there must conflict -> 409
  const res3 = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: iso(2),
    checkOut: iso(3),
    adults: 1,
    children: 0,
    channel: 'direct'
  });
  assertEq(res3.status, 201, 'third reservation created');
  const checkin3 = await api(PMS, 'POST', `/reservations/${res3.json.code}/check-in`, {});
  assertEq(checkin3.status, 200, 'third reservation checked in');
  ok(checkin3.json.roomId !== otherRoom, 'third stay in a different room');
  const blockedMove = await api(PMS, 'POST', `/reservations/${res2.json.code}/room-move`, { toRoomId: checkin3.json.roomId });
  assertEq(blockedMove.status, 409, 'move into occupied room rejected');

  // --- Guest requests
  const request = await api(PMS, 'POST', `/reservations/${res2.json.code}/requests`, {
    type: 'wake_up',
    note: 'Llamada 7:00',
    slaMinutes: 10
  });
  assertEq(request.status, 201, 'guest request created');
  const reqList = await api(PMS, 'GET', `/hotels/${hotelId}/requests?status=open`);
  ok(reqList.json.some((r) => r.id === request.json.id), 'request in open list');
  const done = await api(PMS, 'POST', `/requests/${request.json.id}/complete`);
  assertEq(done.status, 200, 'request completed');
  const doubleDone = await api(PMS, 'POST', `/requests/${request.json.id}/complete`);
  assertEq(doubleDone.status, 409, 'double complete rejected');

  // --- Lost & found
  const item = await api(PMS, 'POST', `/hotels/${hotelId}/lost-and-found`, {
    item: 'iPhone 15',
    foundLocation: 'Habitacion 102',
    foundDate: iso(0),
    roomNumber: '102',
    guestEmail: `f-${stamp}@example.es`
  });
  assertEq(item.status, 201, 'lost item stored');
  ok(item.json.retentionUntil > iso(0), 'retention date set');
  const returned = await api(PMS, 'POST', `/lost-and-found/${item.json.id}/return`, { returnedTo: 'Fran Recepcion' });
  assertEq(returned.status, 200, 'item returned');
  const doubleReturn = await api(PMS, 'POST', `/lost-and-found/${item.json.id}/return`, { returnedTo: 'Otro' });
  assertEq(doubleReturn.status, 409, 'double return rejected');

  // --- Cash close (Z report)
  const cashPayment = await api(PMS, 'POST', `/reservations/${res2.json.code}/payments`, {
    amountCents: 15000,
    method: 'cash'
  });
  assertEq(cashPayment.status, 201, 'cash payment posted');
  const cardPayment = await api(PMS, 'POST', `/reservations/${weekendRes.json.code}/payments`, {
    amountCents: 30000,
    method: 'card'
  });
  assertEq(cardPayment.status, 201, 'card payment posted');

  const close = await api(PMS, 'POST', `/hotels/${hotelId}/cash-close`, {
    countedCashCents: 15000,
    closedBy: 'Fran'
  });
  assertEq(close.status, 201, 'cash close created');
  assertEq(close.json.totals.cash, 15000, 'cash total computed');
  assertEq(close.json.totals.card, 30000, 'card total computed');
  assertEq(close.json.varianceCents, 0, 'variance zero');
  assertEq(close.json.zNumber, 1, 'Z number sequential');

  const doubleClose = await api(PMS, 'POST', `/hotels/${hotelId}/cash-close`, {});
  assertEq(doubleClose.status, 409, 'double cash close for same day rejected');

  const history = await api(PMS, 'GET', `/hotels/${hotelId}/cash-closes`);
  ok(history.json.length === 1 && history.json[0].zNumber === 1, 'cash close history');

  console.log('Smoke Ronda F completed successfully');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
