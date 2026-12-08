const { totpCode } = require('../services/gateway/dist/totp');

const PMS = 'http://localhost:3001';
const GATEWAY = 'http://localhost:3017';
const PAYMENTS = 'http://localhost:3005';
const DW = 'http://localhost:3018';
const MESSAGING = 'http://localhost:3010';
const CHECKIN = 'http://localhost:3011';
const BOOKING = 'http://localhost:3002';

async function api(base, method, path, body, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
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

async function main() {
  const stamp = Date.now();
  await resetUsers();

  // --- Users + roles
  const bootstrap = await api(GATEWAY, 'POST', '/auth/users', {
    email: `abc-admin-${stamp}@example.com`,
    password: 'supersecret1',
    role: 'direccion'
  });
  assertEq(bootstrap.status, 201, 'abc bootstrap direccion user');
  const dirLogin = await api(GATEWAY, 'POST', '/auth/login', {
    email: `abc-admin-${stamp}@example.com`,
    password: 'supersecret1'
  });
  const dirAuth = { authorization: `Bearer ${dirLogin.json.token}` };

  const hk = await api(GATEWAY, 'POST', '/auth/users', {
    email: `abc-hk-${stamp}@example.com`,
    password: 'supersecret1',
    role: 'housekeeper'
  }, dirAuth);
  assertEq(hk.status, 201, 'direccion creates housekeeper user');
  const hkLogin = await api(GATEWAY, 'POST', '/auth/login', {
    email: `abc-hk-${stamp}@example.com`,
    password: 'supersecret1'
  });
  const hkAuth = { authorization: `Bearer ${hkLogin.json.token}` };

  const deniedFinance = await api(GATEWAY, 'GET', `/v1/finance/hotels/00000000-0000-0000-0000-000000000000/pnl`, undefined, hkAuth);
  assertEq(deniedFinance.status, 403, 'housekeeper blocked from finance');
  const allowedOps = await api(GATEWAY, 'GET', '/v1/ops/hotels/00000000-0000-0000-0000-000000000000/attendants', undefined, hkAuth);
  assertEq(allowedOps.status, 200, 'housekeeper allowed in ops');

  // --- 2FA (TOTP)
  const setup = await api(GATEWAY, 'POST', '/auth/2fa/setup', {}, dirAuth);
  assertEq(setup.status, 200, '2fa setup returns secret');
  const secret = setup.json.secret;
  ok(typeof secret === 'string' && secret.length > 10, 'totp secret present');
  const enable = await api(GATEWAY, 'POST', '/auth/2fa/enable', { code: totpCode(secret) }, dirAuth);
  assertEq(enable.status, 200, '2fa enable with valid code');
  const challengeLogin = await api(GATEWAY, 'POST', '/auth/login', {
    email: `abc-admin-${stamp}@example.com`,
    password: 'supersecret1'
  });
  assertEq(challengeLogin.json.twoFactorRequired, true, 'login now requires 2FA');
  const verified = await api(GATEWAY, 'POST', '/auth/2fa/verify', {
    challengeToken: challengeLogin.json.challengeToken,
    code: totpCode(secret)
  });
  assertEq(verified.status, 200, '2fa verify issues token');
  ok(Boolean(verified.json.token), 'verified login token present');

  const users = await api(GATEWAY, 'GET', '/auth/users', undefined, dirAuth);
  assertEq(users.status, 200, 'users list');
  ok(users.json.length >= 2, 'users listed');
  const patched = await api(GATEWAY, 'PATCH', `/auth/users/${hk.json.id}`, { active: false }, dirAuth);
  assertEq(patched.status, 200, 'direccion deactivates user');
  const hkBlocked = await api(GATEWAY, 'POST', '/auth/login', {
    email: `abc-hk-${stamp}@example.com`,
    password: 'supersecret1'
  });
  assertEq(hkBlocked.status, 401, 'deactivated user cannot log in');

  // --- Hotel + data
  const onboarded = await api(PMS, 'POST', '/onboarding', {
    name: `ABC Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B12345678',
    city: 'Barcelona',
    roomsPerFloor: 4,
    roomTypes: [
      { code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 4, basePriceCents: 10000 }
    ]
  });
  assertEq(onboarded.status, 201, 'abc hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;

  const guestPhone = `+3461100${String(stamp).slice(-4)}`;
  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `abc-${stamp}@example.es`,
    firstName: 'Ana',
    lastName: 'Garcia',
    phone: `+3461100${String(stamp).slice(-4)}`,
    language: 'es'
  });
  assertEq(guest.status, 201, 'abc guest created');

  async function makeReservation(checkIn, checkOut, ratePlanId) {
    const res = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
      guestId: guest.json.id,
      roomTypeId,
      ...(ratePlanId ? { ratePlanId } : {}),
      checkIn,
      checkOut,
      adults: 2,
      children: 0,
      channel: 'direct'
    });
    assertEq(res.status, 201, `reservation ${checkIn}->${checkOut}`);
    return res.json;
  }

  // --- Night audit: no-show + fee + report
  const noShowRes = await makeReservation(iso(-10), iso(-3), null);
  const audit = await api(PMS, 'POST', `/hotels/${hotelId}/night-audit`, {});
  assertEq(audit.status, 200, 'night audit executed');
  assertEq(audit.json.no_shows, 1, 'night audit flags no-show');
  assertEq(audit.json.no_show_fee_cents, noShowRes.totalCents, 'no-show fee is 100% by default');
  const auditDate = String(audit.json.business_date).slice(0, 10);
  const auditReplay = await api(PMS, 'POST', `/hotels/${hotelId}/night-audit`, { businessDate: auditDate });
  assertEq(auditReplay.status, 200, 'night audit idempotent');
  assertEq(auditReplay.json.no_show_fee_cents, 70000, 'night audit replay returns stored stats (no double charge)');
  const auditsList = await api(PMS, 'GET', `/hotels/${hotelId}/night-audits?limit=5`);
  assertEq(auditsList.status, 200, 'night audits list');
  const report = await api(PMS, 'GET', `/hotels/${hotelId}/night-audit/${auditDate}/report`);
  assertEq(report.status, 200, 'night audit report');
  ok(Array.isArray(report.json.arrivals), 'report has arrivals');
  ok(Array.isArray(report.json.departures), 'report has departures');
  ok(Array.isArray(report.json.roomsToClean), 'report has rooms to clean');
  ok(report.json.nextBusinessDate, 'report has next business date');

  // --- Cancellation policies
  const strictPlan = await api(PMS, 'POST', `/hotels/${hotelId}/rate-plans`, {
    roomTypeId,
    code: 'STRICT',
    name: 'Tarifa no reembolsable',
    basePriceCents: 9000,
    cancellationPolicy: 'strict',
    noShowFeePct: 100
  });
  assertEq(strictPlan.status, 201, 'strict rate plan created');

  const plans = await api(PMS, 'GET', `/hotels/${hotelId}/rate-plans`);
  const barPlan = (plans.json ?? []).find((p) => p.code.endsWith('-BAR'));
  const flexibleRes = await makeReservation(iso(5), iso(7), barPlan.id);
  const flexCancel = await api(PMS, 'POST', `/reservations/${flexibleRes.code}/cancel`, { reason: 'change of plans' });
  assertEq(flexCancel.status, 200, 'flexible cancel');
  assertEq(flexCancel.json.policy, 'flexible', 'flexible policy applied');
  assertEq(flexCancel.json.penaltyCents, 0, 'flexible penalty is 0');

  const strictRes = await makeReservation(iso(8), iso(10), strictPlan.json.id);
  const strictCancel = await api(PMS, 'POST', `/reservations/${strictRes.code}/cancel`, {});
  assertEq(strictCancel.status, 200, 'strict cancel');
  assertEq(strictCancel.json.policy, 'strict', 'strict policy applied');
  assertEq(strictCancel.json.penaltyCents, strictRes.totalCents, 'strict penalty is 100% of total');
  const folio = await api(PMS, 'GET', `/reservations/${strictRes.code}/folio`);
  ok(
    (folio.json.charges ?? []).some((c) => c.description && c.description.includes('Penalizacion')),
    'penalty charge posted to folio'
  );

  // --- WhatsApp inbound -> unified chat
  const whatsappStay = await makeReservation(iso(-1), iso(1), null);
  await api(PMS, 'POST', `/reservations/${whatsappStay.code}/check-in`, {});
  const webhook = await api(MESSAGING, 'POST', '/webhooks/whatsapp', {
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: `pn-${stamp}` },
              contacts: [{ profile: { name: 'Ana' }, wa_id: String(guestPhone).replace('+', '') }],
              messages: [{ from: String(guestPhone).replace('+', ''), type: 'text', text: { body: 'Hola, la habitacion tiene vistas?' } }]
            }
          }
        ]
      }
    ]
  });
  assertEq(webhook.status, 200, 'whatsapp webhook accepted');
  assertEq(webhook.json.processed.length, 1, 'whatsapp message processed');
  const unread = await api(MESSAGING, 'GET', `/hotels/${hotelId}/chat/unread`);
  const unreadRow = (unread.json ?? []).find((r) => r.reservation_code === whatsappStay.code);
  ok(unreadRow && Number(unreadRow.unread) >= 1, 'inbound whatsapp appears as unread');
  const chat = await api(MESSAGING, 'GET', `/reservations/${whatsappStay.code}/chat`);
  ok((chat.json ?? []).some((m) => m.direction === 'guest_to_staff' && m.body.includes('vistas')), 'inbound message stored in chat');

  // --- Card vault + incidental authorization
  const card = await api(PAYMENTS, 'POST', '/vault/cards', {
    reservationCode: whatsappStay.code,
    hotelId,
    brand: 'visa',
    last4: '4242',
    expMonth: 12,
    expYear: new Date().getFullYear() + 2,
    holder: 'Ana Garcia'
  });
  assertEq(card.status, 201, 'vault card tokenized');
  ok(String(card.json.token).startsWith('tok_'), 'vault card token (no PAN stored)');
  const authz = await api(PAYMENTS, 'POST', `/vault/cards/${card.json.token}/authorize`, { amountCents: 2500 });
  assertEq(authz.status, 200, 'incidental authorization created');
  const capture = await api(PAYMENTS, 'POST', `/intents/${authz.json.intent.id}/capture`, {});
  assertEq(capture.status, 200, 'authorization captured');
  const folioAfterCapture = await api(PMS, 'GET', `/reservations/${whatsappStay.code}/folio`);
  ok(
    (folioAfterCapture.json.payments ?? []).some((p) => p.pspIntentId === authz.json.intent.id),
    'captured vault authorization lands as folio payment'
  );
  const removed = await api(PAYMENTS, 'DELETE', `/vault/cards/${card.json.token}`);
  assertEq(removed.status, 200, 'vault card removed');

  // --- Pickup snapshots (dw)
  const snapshot = await api(DW, 'POST', `/hotels/${hotelId}/pickup-snapshots/run`, { days: 30 });
  assertEq(snapshot.status, 201, 'pickup snapshot run');
  ok(snapshot.json.captured > 0, 'pickup rows captured');
  const trend = await api(DW, 'GET', `/hotels/${hotelId}/pickup-trend?stayDate=${iso(8)}`);
  assertEq(trend.status, 200, 'pickup trend for stay date');
  ok(Array.isArray(trend.json.series) && trend.json.series.length >= 1, 'pickup trend series');

  // --- Scheduled report (messaging)
  const schedule = await api(MESSAGING, 'POST', `/hotels/${hotelId}/reports/schedule`, {
    reportType: 'night_audit',
    hour: 3,
    toEmail: `gm-${stamp}@example.es`
  });
  assertEq(schedule.status, 201, 'scheduled report created');
  const schedules = await api(MESSAGING, 'GET', `/hotels/${hotelId}/reports/schedule`);
  ok((schedules.json ?? []).length >= 1, 'scheduled reports listed');

  // --- Promocodes (booking-engine)
  const promo = await api(BOOKING, 'POST', `/hotels/${hotelId}/promocodes`, {
    code: `ABC${stamp % 100000}`,
    pctOff: 10
  });
  assertEq(promo.status, 201, 'promocode created');
  const quotePlain = await api(BOOKING, 'GET', `/quote?hotelId=${hotelId}&from=${iso(20)}&to=${iso(22)}`);
  assertEq(quotePlain.status, 200, 'plain quote');
  const promoCode = promo.json.code;
  const quotePromo = await api(BOOKING, 'GET', `/quote?hotelId=${hotelId}&from=${iso(20)}&to=${iso(22)}&promoCode=${promoCode}`);
  const plainQuote = quotePlain.json.quotes[0].quote;
  const promoQuote = quotePromo.json.quotes[0].quote;
  assertEq(promoQuote.subtotalCents, Math.round(plainQuote.subtotalCents * 0.9), 'promo discount applied to quote');
  assertEq(quotePromo.json.quotes[0].promoApplied.code, promoCode, 'promo metadata in quote');

  const promoBooking = await api(BOOKING, 'POST', '/bookings', {
    hotelId,
    roomTypeId,
    checkIn: iso(20),
    checkOut: iso(22),
    adults: 2,
    children: 0,
    promoCode,
    guest: { email: `promo-${stamp}@example.es`, firstName: 'Promo', lastName: 'Guest' }
  });
  assertEq(promoBooking.status, 201, 'booking with promo');
  ok(promoBooking.json.discountCents > 0, 'booking returns discount');
  const promoFolio = await api(PMS, 'GET', `/reservations/${promoBooking.json.reservationCode}/folio`);
  ok(
    (promoFolio.json.charges ?? []).some((c) => c.description && c.description.includes('Descuento promo')),
    'discount charge posted to folio'
  );

  // --- Gift vouchers
  const voucher = await api(BOOKING, 'POST', `/hotels/${hotelId}/vouchers`, { amountCents: 5000 });
  assertEq(voucher.status, 201, 'voucher created');
  const voucherGet = await api(BOOKING, 'GET', `/vouchers/${voucher.json.code}`);
  assertEq(voucherGet.json.balanceCents, 5000, 'voucher balance');
  const redeem1 = await api(BOOKING, 'POST', `/vouchers/${voucher.json.code}/redeem`, { amountCents: 2000 });
  assertEq(redeem1.json.balanceCents, 3000, 'voucher redeemed partially');
  const redeemTooMuch = await api(BOOKING, 'POST', `/vouchers/${voucher.json.code}/redeem`, { amountCents: 9999 });
  assertEq(redeemTooMuch.status, 400, 'over-redeem rejected');

  // --- Traveller registration signature (checkin)
  const checkinToken = await api(CHECKIN, 'POST', '/checkins', { reservationCode: promoBooking.json.reservationCode });
  assertEq(checkinToken.status, 201, 'online checkin created');
  const completed = await api(CHECKIN, 'POST', `/checkins/${checkinToken.json.token}/complete`, {
    docType: 'dni',
    docNumber: '12345678Z',
    firstName: 'Promo',
    lastName: 'Guest',
    nationality: 'ES',
    birthdate: '1990-05-10',
    signatureData: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
  });
  assertEq(completed.status, 200, 'checkin completed with signature');
  ok(Boolean(completed.json.signed_at), 'signature timestamp stored');
  const travellers = await api(CHECKIN, 'GET', `/hotels/${hotelId}/travellers`);
  const traveller = (travellers.json ?? []).find((t) => t.reservation_code === promoBooking.json.reservationCode);
  ok(traveller && traveller.has_signature === true, 'traveller has_signature');

  console.log('\nSmoke Rondas A-C completed successfully');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
