const PMS = 'http://localhost:3001';
const GATEWAY = 'http://localhost:3017';
const DW = 'http://localhost:3018';
const HUB = 'http://localhost:3015';
const BI = 'http://localhost:3014';
const CRM = 'http://localhost:3009';

async function resetUsers() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  const { Client } = require('pg');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  await client.query('DELETE FROM rgpd_access_log');
  await client.query('DELETE FROM users');
  await client.end();
}

async function api(base, method, path, body, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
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
  await resetUsers();

  // Gateway: bootstrap + login + roles
  const health = await api(GATEWAY, 'GET', '/healthz');
  assertEq(health.status, 200, 'gateway healthz');

  const unique = Date.now();
  const bootstrap = await api(GATEWAY, 'POST', '/auth/users', {
    email: `admin-${unique}@example.com`,
    password: 'supersecret1',
    role: 'direccion'
  });
  assertEq(bootstrap.status, 201, 'bootstrap direccion user');

  const login = await api(GATEWAY, 'POST', '/auth/login', {
    email: `admin-${unique}@example.com`,
    password: 'supersecret1'
  });
  assertEq(login.status, 200, 'gateway login');
  const token = login.json.token;
  const auth = { authorization: `Bearer ${token}` };

  const recepcion = await api(GATEWAY, 'POST', '/auth/users', {
    email: `rec-${unique}@example.com`,
    password: 'supersecret1',
    role: 'recepcion'
  }, auth);
  assertEq(recepcion.status, 201, 'direccion creates recepcion user');
  const recLogin = await api(GATEWAY, 'POST', '/auth/login', {
    email: `rec-${unique}@example.com`,
    password: 'supersecret1'
  });
  const recToken = recLogin.json.token;

  const deniedLog = await api(GATEWAY, 'GET', '/rgpd/access-log', undefined, { authorization: `Bearer ${recToken}` });
  assertEq(deniedLog.status, 401, 'recepcion blocked from rgpd access log');

  // PMS through gateway proxy: create hotel and reservation data
  const hotel = await api(GATEWAY, 'POST', '/v1/core-pms/hotels', { name: `Hotel Gateway ${unique}`, currency: 'EUR' }, auth);
  assertEq(hotel.status, 201, 'create hotel via gateway proxy');
  const hotelId = hotel.json.id;

  const rt = await api(GATEWAY, 'POST', `/v1/core-pms/hotels/${hotelId}/room-types`, { code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 1 }, auth);
  const roomTypeId = rt.json.id;
  const rp = await api(GATEWAY, 'POST', `/v1/core-pms/hotels/${hotelId}/rate-plans`, { roomTypeId, code: 'BAR', name: 'BAR', basePriceCents: 12000 }, auth);
  const ratePlanId = rp.json.id;
  const guest = await api(GATEWAY, 'POST', `/v1/core-pms/hotels/${hotelId}/guests`, { email: 'g@example.com', firstName: 'Gus', lastName: 'Tavo' }, auth);
  const guestId = guest.json.id;

  // Forecast + overbooking in revenue
  const forecast = await api(GATEWAY, 'POST', `/v1/revenue/rms/${hotelId}/forecast`, { from: '2027-03-01', to: '2027-03-08' }, auth);
  assertEq(forecast.status, 200, 'revenue forecast');
  assertEq(Array.isArray(forecast.json.forecast), true, 'forecast returns series');

  const policyFail = await api(GATEWAY, 'POST', `/v1/revenue/rms/${hotelId}/overbooking-policy`, {}, auth);
  assertEq(policyFail.status, 400, 'overbooking policy requires >= 10 reservations');

  // Restrictions
  const restrictions = await api(GATEWAY, 'PATCH', `/v1/core-pms/rate-plans/${ratePlanId}/restrictions`, { minStay: 2, closedToArrival: false }, auth);
  assertEq(restrictions.status, 200, 'set rate plan restrictions');

  const reservation = await api(GATEWAY, 'POST', `/v1/core-pms/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId, checkIn: '2027-03-10', checkOut: '2027-03-12', adults: 2
  }, auth);
  assertEq(reservation.status, 201, 'reservation respects minStay=2');

  const tooShort = await api(GATEWAY, 'POST', `/v1/core-pms/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId, checkIn: '2027-04-10', checkOut: '2027-04-11', adults: 2
  }, auth);
  assertEq(tooShort.status, 400, 'minStay enforced');

  // Traspaso de huésped/reserva entre hoteles (con consentimiento RGPD)
  const charge = await api(GATEWAY, 'POST', `/v1/core-pms/reservations/${reservation.json.code}/charges`, { description: 'Cena', amountCents: 5000 }, auth);
  assertEq(charge.status, 201, 'charge posted before transfer');

  const sister = await api(GATEWAY, 'POST', '/v1/core-pms/hotels', { name: `Hotel Sister ${unique}`, currency: 'EUR' }, auth);
  const sisterId = sister.json.id;
  const sisterRt = await api(GATEWAY, 'POST', `/v1/core-pms/hotels/${sisterId}/room-types`, { code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 1 }, auth);
  await api(GATEWAY, 'POST', `/v1/core-pms/hotels/${sisterId}/rate-plans`, { roomTypeId: sisterRt.json.id, code: 'BAR', name: 'BAR', basePriceCents: 15000 }, auth);

  const noConsent = await api(GATEWAY, 'POST', `/v1/core-pms/reservations/${reservation.json.code}/transfer`, { targetHotelId: sisterId }, auth);
  assertEq(noConsent.status, 400, 'transfer requires explicit rgpd consent');

  const transfer = await api(GATEWAY, 'POST', `/v1/core-pms/reservations/${reservation.json.code}/transfer`, {
    targetHotelId: sisterId,
    reason: 'guest prefers sister property',
    rgpdConsent: true,
    rgpdBasis: 'contract'
  }, auth);
  assertEq(transfer.status, 201, 'reservation transferred to sister hotel');
  assertEq(transfer.json.to.status, 'confirmed', 'transferred reservation confirmed in target');
  assertEq(transfer.json.from.status, 'transferred', 'source reservation marked transferred');
  assertEq(transfer.json.movedCharges, 1, 'folio charges moved with the guest');

  const newRes = await api(GATEWAY, 'GET', `/v1/core-pms/reservations/${transfer.json.to.code}`, undefined, auth);
  assertEq(newRes.json.totalCents, 30000, 'transferred reservation repriced with target rates');
  assertEq(newRes.json.charges.length, 1, 'charge visible in target folio');

  let loyaltyMoved = false;
  for (let i = 0; i < 8 && !loyaltyMoved; i++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const profiles = await api(CRM, 'GET', `/hotels/${sisterId}/profiles`);
    const profile = (profiles.json ?? []).find((p) => p.email === 'g@example.com');
    if (!profile) continue;
    const loyalty = await api(CRM, 'GET', `/loyalty/${profile.id}`);
    loyaltyMoved = loyalty.status === 200 && Number(loyalty.json.points) >= 5;
  }
  assertEq(loyaltyMoved, true, 'loyalty balance follows guest to target hotel');

  const search = await api(GATEWAY, 'GET', '/v1/core-pms/guests/search?q=g@example.com', undefined, auth);
  assertEq(search.status, 200, 'guest search across hotels');
  assertEq((search.json ?? []).length >= 2, true, 'guest search finds guest in both hotels');
  assertEq(typeof (search.json ?? [])[0].hotelName, 'string', 'guest search includes hotel name');

  // Hub backoff
  const webhook = await api(HUB, 'POST', '/subscriptions', { url: 'http://127.0.0.1:9/nowhere', eventType: 'reservation.created' });
  assertEq(webhook.status, 201, 'hub subscription created');
  const run1 = await api(HUB, 'POST', '/deliveries/run', {});
  assertEq(run1.status, 200, 'hub deliveries run');
  const log = await api(HUB, 'GET', '/delivery-log');
  const lastDelivery = log.json[0];
  assertEq(lastDelivery.status, 'failed', 'delivery failed and scheduled');
  assertEq(lastDelivery.attempts, 1, 'delivery attempts counted');

  // BI alerts
  const alerts = await api(BI, 'GET', `/hotels/${hotelId}/alerts?revparBelowCents=999999&from=2027-03-10&to=2027-03-12`);
  assertEq(alerts.status, 200, 'bi alerts');
  assertEq(alerts.json.alerts.length >= 1, true, 'revpar alert fires below threshold');

  const pickup = await api(BI, 'GET', `/hotels/${hotelId}/pickup?from=2027-03-01&to=2027-03-31`);
  assertEq(pickup.status, 200, 'bi pickup');
  assertEq(Array.isArray(pickup.json.series), true, 'bi pickup series');

  const compset = await api(BI, 'GET', `/hotels/${hotelId}/compset?from=2027-03-01&to=2027-03-08`);
  assertEq(compset.status, 200, 'bi compset curve');

  // CRM RGPD
  const consents = await api(CRM, 'POST', `/profiles/${crypto.randomUUID()}/consents`, { consentType: 'marketing', granted: true });
  assertEq(consents.status, 404, 'consent for unknown profile 404s');

  // DW ETL + dashboards
  const etl = await api(DW, 'POST', '/etl/run', {});
  assertEq(etl.status, 200, 'dw etl run');
  const reservationsDash = await api(DW, 'GET', `/dashboards/reservations?hotelId=${hotelId}`);
  assertEq(reservationsDash.status, 200, 'dw reservations dashboard');
  assertEq(reservationsDash.json.totals.reservations, 1, 'dw sees the new reservation');

  const esg = await api(DW, 'GET', `/dashboards/esg?hotelId=${hotelId}`);
  assertEq(esg.status, 404, 'dw esg without sensor data 404s');

  // Checkin OCR validation (payload check; engine availability is env-dependent)
  const ocrBad = await api(GATEWAY, 'POST', '/v1/checkin/ocr/document', { imageBase64: 'short' }, auth);
  assertEq(ocrBad.status, 400, 'ocr rejects too-short payloads');

  console.log('SMOKE PLATFORM OK');
}

main().catch((err) => {
  console.error('FAIL', err);
  process.exit(1);
});
