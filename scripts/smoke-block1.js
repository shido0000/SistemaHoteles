const { createCipheriv, createHmac } = require('node:crypto');
const { stripeSignatureHeader } = require('../services/payments/dist/stripe');

const PMS = 'http://localhost:3001';
const PAYMENTS = 'http://localhost:3005';
const CHANNEL = 'http://localhost:3003';
const FINANCE = 'http://localhost:3012';
const MESSAGING = 'http://localhost:3010';
const CHECKIN = 'http://localhost:3011';
const INFRA = 'http://localhost:3016';

const REDSYS_SECRET = Buffer.from('ci-redsys-secret-24bytes').toString('base64');
const STRIPE_WEBHOOK_SECRET = 'whsec_ci';

async function api(base, method, path, body, headers = {}, raw = false) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': raw ? 'text/calendar' : 'application/json', ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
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

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function deriveRedsysKey(order) {
  const raw = Buffer.from(REDSYS_SECRET, 'base64');
  const cipher = createCipheriv('des-ede3', raw, null);
  return Buffer.concat([cipher.update(order, 'utf8'), cipher.final()]);
}

async function main() {
  const stamp = Date.now();

  const onboarded = await api(PMS, 'POST', '/onboarding', {
    name: `Block1 Hotel ${stamp}`,
    currency: 'EUR',
    taxId: 'B87654321',
    city: 'Barcelona',
    roomsPerFloor: 4,
    roomTypes: [
      { code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 4, basePriceCents: 9000 }
    ]
  });
  assertEq(onboarded.status, 201, 'block1 hotel onboarded');
  const hotelId = onboarded.json.hotel.id;
  const roomTypeId = onboarded.json.roomTypes[0].id;

  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, {
    email: `block1-${stamp}@example.es`,
    firstName: 'Block',
    lastName: 'One',
    phone: '+34600000001',
    language: 'es'
  });
  assertEq(guest.status, 201, 'guest with phone created');
  const reservation = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId: guest.json.id,
    roomTypeId,
    checkIn: iso(10),
    checkOut: iso(12),
    adults: 2,
    children: 0,
    channel: 'direct'
  });
  assertEq(reservation.status, 201, 'reservation for block1 flows');
  const code = reservation.json.code;

  // --- Redsys: init + signed notification -> captured + folio payment
  const intent = await api(PAYMENTS, 'POST', '/intents', {
    reservationCode: code,
    hotelId,
    amountCents: 8000
  });
  assertEq(intent.status, 201, 'payment intent created');
  const init = await api(PAYMENTS, 'POST', `/intents/${intent.json.id}/redsys/init`, {
    merchantCode: '999008881',
    terminal: '1'
  });
  assertEq(init.status, 200, 'redsys init returns signed form');
  assertEq(init.json.form.signatureVersion, 'HMAC_SHA256_V1', 'redsys signature version');
  const params = JSON.parse(Buffer.from(init.json.form.merchantParameters.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  ok(params.DS_MERCHANT_AMOUNT === '8000' && params.DS_MERCHANT_MERCHANTCODE === '999008881', 'redsys merchant params (amount, FUC)');

  const notification = JSON.stringify({
    Ds_Order: params.DS_MERCHANT_ORDER,
    Ds_Amount: '8000',
    Ds_Response: '0000',
    Ds_MerchantCode: '999008881',
    Ds_Date: '01/01/2026',
    Ds_AuthorisationCode: '654321'
  });
  const merchantParameters = b64url(Buffer.from(notification, 'utf8'));
  const sig = b64url(createHmac('sha256', deriveRedsysKey(params.DS_MERCHANT_ORDER)).update(merchantParameters).digest());
  const webhookBody = new URLSearchParams({
    Ds_SignatureVersion: 'HMAC_SHA256_V1',
    Ds_MerchantParameters: merchantParameters,
    Ds_Signature: sig
  }).toString();
  const badSig = await api(PAYMENTS, 'POST', '/webhooks/redsys', new URLSearchParams({
    Ds_SignatureVersion: 'HMAC_SHA256_V1',
    Ds_MerchantParameters: merchantParameters,
    Ds_Signature: 'invalid'
  }).toString(), { 'content-type': 'application/x-www-form-urlencoded' }, true);
  assertEq(badSig.status, 400, 'redsys webhook rejects invalid signature');
  const notified = await api(PAYMENTS, 'POST', '/webhooks/redsys', webhookBody, { 'content-type': 'application/x-www-form-urlencoded' }, true);
  assertEq(notified.status, 200, 'redsys webhook accepted');
  assertEq(notified.json.captured, true, 'redsys notification captured payment');
  const intentAfter = await api(PAYMENTS, 'GET', `/intents/${intent.json.id}`);
  assertEq(intentAfter.json.status, 'captured', 'intent captured via redsys');
  assertEq(intentAfter.json.threeds, 'required', '3-D Secure recorded (hosted redsys)');
  const folio = await api(PMS, 'GET', `/reservations/${code}/folio`);
  ok(folio.json.paymentsTotalCents >= 8000, 'folio includes redsys payment');
  const replay = await api(PAYMENTS, 'POST', '/webhooks/redsys', webhookBody, { 'content-type': 'application/x-www-form-urlencoded' }, true);
  assertEq(replay.json.ignored, 'already captured', 'redsys webhook idempotent');

  // --- Stripe: session requires real key; webhook signature verified
  const intent2 = await api(PAYMENTS, 'POST', '/intents', {
    reservationCode: code,
    hotelId,
    amountCents: 3000
  });
  const stripeSession = await api(PAYMENTS, 'POST', `/intents/${intent2.json.id}/stripe/session`, {});
  assertEq(stripeSession.status, 409, 'stripe session requires STRIPE_SECRET_KEY (sim mode)');
  const stripeBadPayload = JSON.stringify({ type: 'payment_intent.succeeded' });
  const stripeBad = await api(PAYMENTS, 'POST', '/webhooks/stripe', stripeBadPayload, {
    'content-type': 'application/json',
    'stripe-signature': 't=1,v1=deadbeef'
  }, true);
  assertEq(stripeBad.status, 400, 'stripe webhook rejects invalid signature');
  const stripePayload = JSON.stringify({ type: 'payment_intent.succeeded', data: { object: { id: 'pi_missing' } } });
  const stripeOk = await api(PAYMENTS, 'POST', '/webhooks/stripe', stripePayload, {
    'content-type': 'application/json',
    'stripe-signature': stripeSignatureHeader(STRIPE_WEBHOOK_SECRET, stripePayload)
  }, true);
  assertEq(stripeOk.status, 200, 'stripe webhook accepts valid signature');
  assertEq(stripeOk.json.ignored, 'unknown or already captured', 'stripe webhook ignores unknown intent');

  // --- iCal (Airbnb) export + import
  const channel = await api(CHANNEL, 'POST', '/channels', { name: `Airbnb ${stamp}`, ota: 'airbnb' });
  assertEq(channel.status, 201, 'airbnb channel created');
  const listing = await api(CHANNEL, 'POST', '/listings', {
    channelId: channel.json.id,
    hotelId,
    roomTypeId,
    externalCode: `AIRB-${stamp}`
  });
  assertEq(listing.status, 201, 'listing mapped');
  const ics = await api(CHANNEL, 'GET', `/channels/${channel.json.id}/ical.ics`);
  assertEq(ics.status, 200, 'ical export');
  ok(ics.text.includes('BEGIN:VCALENDAR') && ics.text.includes(code), 'ical contains reservation');
  const importedIcs = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    `UID:AIRB-IMPORT-${stamp}`,
    `DTSTART;VALUE=DATE:${iso(20).replace(/-/g, '')}`,
    `DTEND;VALUE=DATE:${iso(22).replace(/-/g, '')}`,
    'SUMMARY:Airbnb Guest',
    'DESCRIPTION:guest: airbnb-import@example.com',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');
  const imported = await api(CHANNEL, 'POST', `/channels/${channel.json.id}/ical/import`, importedIcs, {}, true);
  assertEq(imported.status, 200, 'ical import');
  assertEq(imported.json.imported, 1, 'ical import creates reservation');
  const importedAgain = await api(CHANNEL, 'POST', `/channels/${channel.json.id}/ical/import`, importedIcs, {}, true);
  assertEq(importedAgain.json.skipped.length, 1, 'ical import dedupes by uid');

  // --- Booking.com XML push (AVASTAY/AVA)
  const push = await api(CHANNEL, 'POST', `/channels/${channel.json.id}/push-availability`, {
    hotelId,
    roomTypeId,
    hotelCode: 'H001',
    roomTypeCode: 'STD',
    days: [
      { date: iso(30), available: 3, priceCents: 9000 },
      { date: iso(31), available: 2, priceCents: 9500 },
      { date: iso(32), available: 0, closed: true }
    ]
  });
  assertEq(push.status, 200, 'booking xml push');
  assertEq(push.json.mode, 'mock', 'booking xml push in sim mode without endpoint');

  // --- Verifactu AEAT
  const invoice = await api(FINANCE, 'POST', '/invoices', {
    reservationCode: code,
    issuerNif: 'B87654321',
    series: 'V'
  });
  assertEq(invoice.status, 201, 'invoice for verifactu');
  const vfSend = await api(FINANCE, 'POST', `/invoices/${invoice.json.id}/verifactu/send`, {});
  assertEq(vfSend.status, 200, 'verifactu send');
  assertEq(vfSend.json.mode, 'mock', 'verifactu in sim mode without endpoint');
  assertEq(vfSend.json.invoice.aeat_status, 'sent', 'verifactu status sent');
  ok(String(vfSend.json.invoice.aeat_csv).startsWith('MOCK-'), 'verifactu mock CSV receipt');
  const vfAgain = await api(FINANCE, 'POST', `/invoices/${invoice.json.id}/verifactu/send`, {});
  assertEq(vfAgain.status, 409, 'verifactu send idempotent (no re-envio)');

  // --- SES.Hospedajes
  const checkin = await api(CHECKIN, 'POST', '/checkins', { reservationCode: code });
  ok(checkin.status === 201 || checkin.status === 200, 'online check-in opened');
  const completed = await api(CHECKIN, 'POST', `/checkins/${checkin.json.token}/complete`, {
    docType: 'dni',
    docNumber: '12345678Z',
    firstName: 'Block',
    lastName: 'One',
    nationality: 'ES',
    birthdate: '1990-05-10'
  });
  assertEq(completed.status, 200, 'check-in completed');
  const ses = await api(CHECKIN, 'POST', `/checkins/${checkin.json.token}/ses/submit`, {});
  assertEq(ses.status, 200, 'ses submit');
  assertEq(ses.json.mode, 'mock', 'ses in sim mode without endpoint');
  ok(String(ses.json.checkin.ses_receipt).startsWith('MOCK-SES-'), 'ses receipt recorded');

  // --- WhatsApp / SMS providers
  const template = await api(MESSAGING, 'POST', `/hotels/${hotelId}/templates`, {
    code: 'WA-BLOCK1',
    channel: 'whatsapp',
    body: 'Hola {{guestFirstName}}, tu reserva {{reservationCode}} esta confirmada'
  });
  assertEq(template.status, 201, 'whatsapp template created');
  const sent = await api(MESSAGING, 'POST', `/reservations/${code}/send`, { templateCode: 'WA-BLOCK1' });
  assertEq(sent.status, 201, 'whatsapp send');
  assertEq(sent.json.deliveryMode, 'mock', 'whatsapp in sim mode without token');
  assertEq(sent.json.status, 'sent_mock', 'whatsapp message marked sent_mock');
  const smsTemplate = await api(MESSAGING, 'POST', `/hotels/${hotelId}/templates`, {
    code: 'SMS-BLOCK1',
    channel: 'sms',
    body: 'Codigo {{reservationCode}}'
  });
  assertEq(smsTemplate.status, 201, 'sms template created');
  const sentSms = await api(MESSAGING, 'POST', `/reservations/${code}/send`, { templateCode: 'SMS-BLOCK1' });
  assertEq(sentSms.status, 201, 'sms send');
  assertEq(sentSms.json.status, 'sent_mock', 'sms message marked sent_mock');

  // --- Cerraduras + BMS
  const rooms = await api(PMS, 'GET', `/hotels/${hotelId}/rooms`);
  const roomNumber = rooms.json[0].number;
  const lock = await api(INFRA, 'POST', `/rooms/${roomNumber}/lock-credential`, {
    hotelId,
    validFrom: new Date().toISOString(),
    validUntil: new Date(Date.now() + 86400000).toISOString()
  });
  assertEq(lock.status, 200, 'lock credential issued');
  assertEq(lock.json.mode, 'mock', 'lock credential in sim mode without Salto/ASSA env');
  ok(/^\d{6}$/.test(lock.json.pin), 'lock PIN generated');
  const bms = await api(INFRA, 'POST', `/rooms/${roomNumber}/bms/mode`, { hotelId, mode: 'eco' });
  assertEq(bms.status, 200, 'bms mode change');
  assertEq(bms.json.mode, 'mock', 'bms in sim mode without endpoint');
  assertEq(bms.json.applied, 'eco', 'bms eco applied');

  console.log('\nAll block1 smoke checks passed');
}

main().catch((err) => {
  console.error('FAIL unexpected error:', err);
  process.exit(1);
});
