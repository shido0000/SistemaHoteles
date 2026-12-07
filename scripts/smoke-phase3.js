const PMS = 'http://localhost:3001';
const OPS = 'http://localhost:3006';
const FNB = 'http://localhost:3007';
const LEISURE = 'http://localhost:3008';

async function api(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const hotel = await api(PMS, 'POST', '/hotels', { name: 'Hotel Ops Test', currency: 'EUR' });
  assertEq(hotel.status, 201, 'create hotel');
  const hotelId = hotel.json.id;

  const rt = await api(PMS, 'POST', `/hotels/${hotelId}/room-types`, { code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 3 });
  const roomTypeId = rt.json.id;
  for (let i = 1; i <= 3; i++) await api(PMS, 'POST', `/hotels/${hotelId}/rooms`, { roomTypeId, number: `2${i}0`, floor: 2 });
  const rp = await api(PMS, 'POST', `/hotels/${hotelId}/rate-plans`, { roomTypeId, code: 'BAR', name: 'Best Available', basePriceCents: 12000 });
  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, { email: 'ops@example.com', firstName: 'Omar', lastName: 'Ps', language: 'es' });
  const guestId = guest.json.id;

  const res1 = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId: rp.json.id, checkIn: '2026-07-01', checkOut: '2026-07-03', adults: 2, channel: 'direct'
  });
  const code1 = res1.json.code;
  await api(PMS, 'POST', `/reservations/${code1}/check-in`, {});

  const attendant = await api(OPS, 'POST', `/hotels/${hotelId}/attendants`, { name: 'Lucia Gomez', shift: 'morning' });
  assertEq(attendant.status, 201, 'attendant created');

  const wo = await api(OPS, 'POST', '/work-orders', { hotelId, area: 'Piscina', title: 'Fuga en depuradora', priority: 'high' });
  assertEq(wo.status, 201, 'work order created');
  await api(OPS, 'POST', `/work-orders/${wo.json.id}/start`);
  const woDone = await api(OPS, 'POST', `/work-orders/${wo.json.id}/complete`);
  assertEq(woDone.json.status, 'done', 'work order completed');

  const plan = await api(OPS, 'POST', `/hotels/${hotelId}/preventive-plans`, { asset: 'Caldera A', title: 'Revisión anual', everyDays: 180, nextDueAt: '2020-01-01' });
  assertEq(plan.status, 201, 'preventive plan created');
  const due = await api(OPS, 'GET', `/hotels/${hotelId}/preventive-plans/due`);
  assertEq(due.json.length >= 1, true, 'preventive plan due listed');

  const checkout = await api(PMS, 'POST', `/reservations/${code1}/check-out`, {});
  assertEq(checkout.json.status, 'checked_out', 'checkout done');

  await sleep(4500);
  const tasks = await api(OPS, 'GET', `/tasks?hotelId=${hotelId}&status=pending`);
  assertEq(tasks.json.length, 1, 'auto departure_clean task created on checkout event');
  const task = tasks.json[0];
  assertEq(task.type, 'departure_clean', 'task type departure_clean');
  assertEq(task.room_number, '210', 'task has room number 210');

  const assigned = await api(OPS, 'POST', `/tasks/${task.id}/assign`, { assigneeId: attendant.json.id });
  assertEq(assigned.json.status, 'in_progress', 'task assigned');
  const completed = await api(OPS, 'POST', `/tasks/${task.id}/complete`);
  assertEq(completed.json.status, 'done', 'task completed');
  const rooms = await api(PMS, 'GET', `/hotels/${hotelId}/rooms`);
  const room210 = rooms.json.find((r) => r.number === '210');
  assertEq(room210.status, 'clean', 'PMS room 210 set to clean after task');

  const outlet = await api(FNB, 'POST', `/hotels/${hotelId}/outlets`, { name: 'Restaurante Vista', type: 'restaurant' });
  const outletId = outlet.json.id;
  const item1 = await api(FNB, 'POST', '/menu-items', { outletId, name: 'Paella', priceCents: 2200 });
  const item2 = await api(FNB, 'POST', '/menu-items', { outletId, name: 'Vino Tinto', priceCents: 800 });

  const res2 = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId: rp.json.id, checkIn: '2026-07-10', checkOut: '2026-07-12', adults: 2, channel: 'direct'
  });
  const code2 = res2.json.code;

  const order = await api(FNB, 'POST', '/orders', {
    hotelId, outletId, reservationCode: code2, tableLabel: 'M12',
    lines: [{ menuItemId: item1.json.id, qty: 2 }, { menuItemId: item2.json.id, qty: 1 }]
  });
  assertEq(order.status, 201, 'F&B order created');
  assertEq(order.json.total_cents, 5200, 'F&B order total 52.00 EUR');

  await api(FNB, 'POST', `/orders/${order.json.id}/close`);
  const folio = await api(PMS, 'GET', `/reservations/${code2}`);
  assertEq(folio.json.charges.length, 1, 'F&B close posted charge to folio');
  assertEq(folio.json.charges[0].amountCents, 5200, 'F&B folio charge 52.00 EUR');

  await api(FNB, 'POST', `/hotels/${hotelId}/stock`, { ingredient: 'Arroz bomba', qty: 10, unit: 'kg', type: 'in', unitCostCents: 300 });
  const recipe = await api(FNB, 'POST', `/hotels/${hotelId}/recipes`, {
    name: 'Paella 4p', outputPortions: 4,
    ingredients: [{ ingredient: 'Arroz bomba', qty: 0.5, unit: 'kg' }]
  });
  const cost = await api(FNB, 'GET', `/recipes/${recipe.json.id}/cost`);
  assertEq(cost.json.costPerPortionCents, 38, 'escandallo cost per portion 0.38 EUR (0.5kg x 300c / 4)');
  const levels = await api(FNB, 'GET', `/hotels/${hotelId}/stock/levels`);
  assertEq(levels.json[0].onHand, 10, 'stock level 10 kg');

  const spa = await api(LEISURE, 'POST', `/hotels/${hotelId}/spa-services`, { name: 'Masaje relajante', durationMin: 50, priceCents: 6000 });
  const appointment = await api(LEISURE, 'POST', '/spa/appointments', {
    hotelId, serviceId: spa.json.id, reservationCode: code2, guestName: 'Omar Ps', startsAt: '2026-07-11T10:00:00Z'
  });
  assertEq(appointment.status, 201, 'spa appointment booked');
  const clash = await api(LEISURE, 'POST', '/spa/appointments', {
    hotelId, serviceId: spa.json.id, guestName: 'Otro', startsAt: '2026-07-11T10:00:00Z'
  });
  assertEq(clash.status, 409, 'spa slot clash rejected 409');
  await api(LEISURE, 'POST', `/spa/appointments/${appointment.json.id}/complete`);
  const folio2 = await api(PMS, 'GET', `/reservations/${code2}`);
  assertEq(folio2.json.charges.length, 2, 'spa completion posted charge to folio');
  assertEq(folio2.json.charges[1].amountCents, 6000, 'spa charge 60.00 EUR');

  const space = await api(LEISURE, 'POST', `/hotels/${hotelId}/function-spaces`, { name: 'Salon Gaudi', capacity: 120, dailyRateCents: 90000 });
  const lead = await api(LEISURE, 'POST', `/hotels/${hotelId}/event-leads`, { company: 'Acme Events', contactName: 'Eva' });
  const booking = await api(LEISURE, 'POST', `/hotels/${hotelId}/event-bookings`, {
    leadId: lead.json.id, spaceId: space.json.id, eventDate: '2026-09-15', pax: 80, menuCentsPerPax: 4500
  });
  assertEq(booking.status, 201, 'MICE event booking created as option');
  assertEq(booking.json.totalCents, 90000 + 80 * 4500, 'event total = space + menu x pax');
  const confirm = await api(LEISURE, 'POST', `/event-bookings/${booking.json.id}/confirm`);
  assertEq(confirm.json.status, 'confirmed', 'event booking confirmed');

  console.log('SMOKE PHASE 3 OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
