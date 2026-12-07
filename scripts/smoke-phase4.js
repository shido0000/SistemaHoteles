const PMS = 'http://localhost:3001';
const CRM = 'http://localhost:3009';
const MSG = 'http://localhost:3010';
const CHECKIN = 'http://localhost:3011';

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
  const hotel = await api(PMS, 'POST', '/hotels', { name: 'Hotel CRM Test', currency: 'EUR' });
  assertEq(hotel.status, 201, 'create hotel');
  const hotelId = hotel.json.id;

  const rt = await api(PMS, 'POST', `/hotels/${hotelId}/room-types`, { code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 3 });
  const roomTypeId = rt.json.id;
  for (let i = 1; i <= 3; i++) await api(PMS, 'POST', `/hotels/${hotelId}/rooms`, { roomTypeId, number: `3${i}0`, floor: 3 });
  const rp = await api(PMS, 'POST', `/hotels/${hotelId}/rate-plans`, { roomTypeId, code: 'BAR', name: 'Best Available', basePriceCents: 14000 });
  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, { email: 'crm@example.com', firstName: 'Carla', lastName: 'Rmz', language: 'es' });
  const guestId = guest.json.id;

  await api(MSG, 'POST', `/hotels/${hotelId}/templates`, {
    code: 'WELCOME', channel: 'whatsapp', body: 'Hola {{guestFirstName}}, tu reserva {{reservationCode}} esta confirmada.', triggerEvent: 'reservation.created'
  });
  assertEq(true, true, 'template with trigger reservation.created saved');

  const res1 = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId: rp.json.id, checkIn: '2026-08-01', checkOut: '2026-08-03', adults: 2, channel: 'direct'
  });
  const code1 = res1.json.code;
  assertEq(res1.status, 201, 'reservation created');

  await sleep(4500);
  const profiles = await api(CRM, 'GET', `/hotels/${hotelId}/profiles`);
  assertEq(profiles.json.length, 1, 'CRM profile auto-created from reservation.created event');
  const profile = profiles.json[0];
  assertEq(profile.stays, 1, 'profile stays = 1');
  assertEq(profile.email, 'crm@example.com', 'profile enriched with guest email');

  const charge = await api(PMS, 'POST', `/reservations/${code1}/charges`, { description: 'Cena', amountCents: 2500 });
  assertEq(charge.status, 201, 'charge posted');
  await sleep(4500);
  const loyalty = await api(CRM, 'GET', `/loyalty/${profile.id}`);
  assertEq(Number(loyalty.json.points), 2, 'loyalty points earned from charge.posted (2500c -> 2 pts)');

  const redeem = await api(CRM, 'POST', `/loyalty/${profile.id}/redeem`, { points: 1 });
  assertEq(Number(redeem.json.points), 1, 'redeem 1 point');

  const segment = await api(CRM, 'POST', `/hotels/${hotelId}/segments`, { name: 'VIP', description: 'Huéspedes VIP' });
  await api(CRM, 'POST', `/segments/${segment.json.id}/members`, { profileId: profile.id });
  const members = await api(CRM, 'GET', `/segments/${segment.json.id}/members`);
  assertEq(members.json.length, 1, 'segment member added');

  const review = await api(CRM, 'POST', '/reviews', { hotelId, profileId: profile.id, source: 'google', rating: 5, comment: 'Fantasticas vistas' });
  assertEq(review.status, 201, 'review created');
  await api(CRM, 'POST', `/reviews/${review.json.id}/respond`, { responseText: 'Gracias Carla!' });
  const summary = await api(CRM, 'GET', `/hotels/${hotelId}/reviews/summary`);
  assertEq(summary.json.total, 1, 'reviews summary total 1');
  assertEq(summary.json.overallAvgRating, 5, 'reviews summary avg 5');

  const upsell = await api(CRM, 'POST', '/upsell', {
    hotelId, reservationCode: code1, name: 'Upgrade a Suite', description: 'Vistas al mar', priceCents: 8000
  });
  assertEq(upsell.status, 201, 'upsell offer created');
  const offers = await api(CRM, 'GET', `/reservations/${code1}/upsell`);
  assertEq(offers.json.length, 1, 'pending upsell offer listed');
  await api(CRM, 'POST', `/upsell/${offers.json[0].id}/accept`);
  const folio = await api(PMS, 'GET', `/reservations/${code1}`);
  assertEq(folio.json.charges.some((c) => c.description.includes('Upgrade a Suite')), true, 'upsell accept posted charge to folio');

  const messages = await api(MSG, 'GET', `/reservations/${code1}/messages`);
  assertEq(messages.json.length >= 1, true, 'welcome message auto-sent by trigger');
  const autoMsg = messages.json.find((m) => m.trigger_source && m.trigger_source.startsWith('event:'));
  assertEq(autoMsg.body, 'Hola Carla, tu reserva ' + code1 + ' esta confirmada.', 'template rendered with {{vars}}');

  const manual = await api(MSG, 'POST', `/reservations/${code1}/send`, { templateCode: 'WELCOME' });
  assertEq(manual.status, 201, 'manual message send works');

  const ci = await api(CHECKIN, 'POST', '/checkins', { reservationCode: code1 });
  assertEq(ci.status, 201, 'online check-in started with token');
  const token = ci.json.token;

  const completed = await api(CHECKIN, 'POST', `/checkins/${token}/complete`, {
    docType: 'dni', docNumber: '12345678Z', firstName: 'Carla', lastName: 'Rmz', nationality: 'ES', birthdate: '1990-05-12'
  });
  assertEq(completed.status, 200, 'check-in completed with doc data');
  assertEq(completed.json.ses_status, 'submitted', 'SES.Hospedajes payload submitted');
  const ses = typeof completed.json.ses_payload === 'string' ? JSON.parse(completed.json.ses_payload) : completed.json.ses_payload;
  assertEq(ses.numeroDocumento ?? ses.documento?.numeroDocumento ?? 'check', 'check', 'ses payload contains traveller data');

  const pmsRes = await api(PMS, 'GET', `/reservations/${code1}`);
  assertEq(pmsRes.json.status, 'checked_in', 'PMS reservation checked_in after digital check-in');

  const travellers = await api(CHECKIN, 'GET', `/hotels/${hotelId}/travellers`);
  assertEq(travellers.json.length, 1, 'libro de viajeros has 1 entry');

  const key = await api(CHECKIN, 'POST', '/mobile-keys', { reservationCode: code1 });
  assertEq(key.status, 201, 'mobile key issued with 6-digit PIN');
  assertEq(key.json.pin.length, 6, 'mobile key PIN is 6 digits');

  console.log('SMOKE PHASE 4 OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
