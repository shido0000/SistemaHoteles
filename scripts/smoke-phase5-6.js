const http = require('node:http');
const PMS = 'http://localhost:3001';
const FIN = 'http://localhost:3012';
const HR = 'http://localhost:3013';
const BI = 'http://localhost:3014';
const HUB = 'http://localhost:3015';
const INFRA = 'http://localhost:3016';

async function api(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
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
  const hotel = await api(PMS, 'POST', '/hotels', { name: 'Hotel Finance Test', currency: 'EUR' });
  assertEq(hotel.status, 201, 'create hotel');
  const hotelId = hotel.json.id;

  const rt = await api(PMS, 'POST', `/hotels/${hotelId}/room-types`, { code: 'STD', name: 'Doble', maxOccupancy: 2, totalRooms: 2 });
  const roomTypeId = rt.json.id;
  for (let i = 1; i <= 2; i++) await api(PMS, 'POST', `/hotels/${hotelId}/rooms`, { roomTypeId, number: `4${i}0`, floor: 4 });
  const rp = await api(PMS, 'POST', `/hotels/${hotelId}/rate-plans`, { roomTypeId, code: 'BAR', name: 'Best Available', basePriceCents: 18000 });
  const guest = await api(PMS, 'POST', `/hotels/${hotelId}/guests`, { email: 'fin@example.com', firstName: 'Fede', lastName: 'Nan', language: 'es' });
  const guestId = guest.json.id;

  const res1 = await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId: rp.json.id, checkIn: '2026-10-01', checkOut: '2026-10-03', adults: 2, channel: 'direct'
  });
  const code1 = res1.json.code;
  await api(PMS, 'POST', `/reservations/${code1}/charges`, { description: 'Parking', amountCents: 1500 });

  const invoice = await api(FIN, 'POST', '/invoices', { reservationCode: code1, issuerNif: 'B12345678', category: '4' });
  assertEq(invoice.status, 201, 'invoice created');
  assertEq(invoice.json.base_cents, 37500, 'invoice base = room 360.00 EUR + parking 15.00 EUR');
  assertEq(invoice.json.iva_cents, 3750, 'IVA 10% lodging');
  assertEq(invoice.json.ieet_cents, 1000, 'IEET cat.4: 2.50 EUR x 2 pax x 2 noches');
  assertEq(invoice.json.total_cents, 42250, 'invoice total');

  const verify = await api(FIN, 'GET', `/invoices/${invoice.json.id}/verify`);
  assertEq(verify.json.valid, true, 'Verifactu huella chain valid');

  const facturae = await api(FIN, 'GET', `/invoices/${invoice.json.id}/facturae`);
  assertEq(String(facturae.json).includes('<fe:InvoiceNumber'), true, 'Facturae XML generated');
  assertEq(String(facturae.json).includes('B12345678'), true, 'Facturae XML contains issuer NIF');

  await api(FIN, 'POST', `/hotels/${hotelId}/journal`, { entryDate: '2026-10-01', department: 'rooms', concept: 'Alojamiento', revenueCents: 37500, costCents: 12000 });
  await api(FIN, 'POST', `/hotels/${hotelId}/journal`, { entryDate: '2026-10-01', department: 'fnb', concept: 'Restaurante', revenueCents: 9000, costCents: 3500 });
  await api(FIN, 'POST', `/hotels/${hotelId}/journal`, { entryDate: '2026-10-02', department: 'undistributed', concept: 'Administracion', costCents: 2000 });
  const pnl = await api(FIN, 'GET', `/hotels/${hotelId}/pnl?from=2026-10-01&to=2026-10-31`);
  const totalRevenue = pnl.json.schedules.reduce((a, s) => a + s.revenueCents, 0);
  const totalCost = pnl.json.schedules.reduce((a, s) => a + s.costCents, 0);
  const rooms = pnl.json.schedules.find((s) => s.schedule === 'rooms');
  assertEq(totalRevenue, 46500, 'P&L total revenue 465.00 EUR');
  assertEq(totalCost, 17500, 'P&L total cost 175.00 EUR');
  assertEq(pnl.json.gopCents, 29000, 'GOP = 290.00 EUR (USALI)');
  assertEq(rooms.profitCents, 25500, 'rooms GOP 255.00 EUR');

  const ieetReport = await api(FIN, 'GET', `/hotels/${hotelId}/ieet/report`);
  assertEq(ieetReport.json.totalIeetCents, 1000, 'IEET report aggregates 10.00 EUR');

  const emp = await api(HR, 'POST', `/hotels/${hotelId}/employees`, { name: 'Marta Ruiz', role: 'recepcion', nif: '12345678Z' });
  assertEq(emp.status, 201, 'employee created');
  const shift = await api(HR, 'POST', '/shifts', { employeeId: emp.json.id, shiftDate: '2026-10-05', startTime: '09:00', endTime: '17:00' });
  assertEq(shift.status, 201, 'shift created');
  await api(HR, 'POST', '/clockins', { employeeId: emp.json.id });
  await sleep(1100);
  await api(HR, 'POST', '/clockouts', { employeeId: emp.json.id });
  const today = new Date().toISOString().slice(0, 10);
  const hours = await api(HR, 'GET', `/employees/${emp.json.id}/hours?from=${today}&to=${today}`);
  assertEq(Number(hours.json.hours) > 0, true, 'clockin/clockout hours tracked');

  const kpis = await api(BI, 'GET', `/hotels/${hotelId}/kpis?from=2026-10-01&to=2026-10-03`);
  assertEq(kpis.status, 200, 'BI kpis computed');
  assertEq(kpis.json.roomsSold, 2, 'BI rooms sold 2 (2 nights x 1 res)');
  assertEq(kpis.json.occupancyPct, 50, 'BI occupancy 50%');
  assertEq(kpis.json.adrCents, 18000, 'BI ADR 180.00 EUR');
  assertEq(kpis.json.revparCents, 9000, 'BI RevPAR 90.00 EUR');

  const ine = await api(BI, 'GET', `/hotels/${hotelId}/ine-export?month=2026-10`);
  assertEq(ine.status, 200, 'INE export generated');
  assertEq(typeof ine.json === 'string' && ine.json.includes('2026-10'), true, 'INE CSV contains month');

  let delivered = null;
  const hookServer = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      delivered = { url: req.url, body: JSON.parse(data || '{}') };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"received":true}');
    });
  });
  await new Promise((r) => hookServer.listen(3999, r));

  const apiKey = await api(HUB, 'POST', '/api-keys', { label: 'integracion-ota' });
  assertEq(apiKey.status, 201, 'hub api key created');
  assertEq(String(apiKey.json.key).startsWith('sk_'), true, 'hub api key has sk_ prefix');

  const sub = await api(HUB, 'POST', '/subscriptions', { hotelId, url: 'http://localhost:3999/webhook', eventType: 'reservation.created' });
  assertEq(sub.status, 201, 'hub subscription created');

  await api(PMS, 'POST', `/hotels/${hotelId}/reservations`, {
    guestId, roomTypeId, ratePlanId: rp.json.id, checkIn: '2026-11-01', checkOut: '2026-11-02', adults: 2, channel: 'booking_com'
  });
  await sleep(4500);
  const run = await api(HUB, 'POST', '/deliveries/run', {});
  assertEq(run.status, 200, 'hub delivery run executed');
  assertEq(delivered !== null, true, 'webhook received by subscriber');
  assertEq(delivered.url, '/webhook', 'webhook URL path');
  assertEq(typeof delivered.body.type === 'string' && delivered.body.type.startsWith('reservation.'), true, 'webhook body contains event type');

  const log = await api(HUB, 'GET', '/delivery-log');
  assertEq(log.json.length >= 1, true, 'delivery log recorded');
  assertEq(log.json[0].status, 'delivered', 'delivery status delivered');
  hookServer.close();

  const reading1 = await api(INFRA, 'POST', `/hotels/${hotelId}/sensor-readings`, { sensorType: 'energy', zone: 'planta-4', value: 125.5, unit: 'kWh' });
  assertEq(reading1.status, 201, 'sensor reading created');
  await api(INFRA, 'POST', `/hotels/${hotelId}/sensor-readings`, { sensorType: 'water', zone: 'spa', value: 3.2, unit: 'm3' });
  const energy = await api(INFRA, 'GET', `/hotels/${hotelId}/energy-report`);
  assertEq(energy.json.consumption.energy.total, 125.5, 'energy report total 125.5 kWh');
  assertEq(energy.json.consumption.water.total, 3.2, 'energy report water 3.2 m3');

  const voucherRes = await api(INFRA, 'POST', `/hotels/${hotelId}/wifi-vouchers`, { days: 3, quantity: 2 });
  assertEq(voucherRes.json.length, 2, '2 wifi vouchers generated');
  const code = voucherRes.json[0].code;
  const use1 = await api(INFRA, 'POST', '/wifi-vouchers/use', { code, usedBy: 'guest-carla' });
  assertEq(use1.json.status, 'used', 'wifi voucher used');
  const use2 = await api(INFRA, 'POST', '/wifi-vouchers/use', { code, usedBy: 'otro' });
  assertEq(use2.status, 409, 'wifi voucher reuse rejected 409');

  const lock = await api(INFRA, 'POST', `/hotels/${hotelId}/lock-events`, { roomNumber: '401', action: 'unlock', source: 'mobile_key' });
  assertEq(lock.status, 201, 'lock event recorded');
  const locks = await api(INFRA, 'GET', `/hotels/${hotelId}/lock-events?roomNumber=401`);
  assertEq(locks.json.length, 1, 'lock events listed for room 401');

  console.log('SMOKE PHASE 5-6 OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
