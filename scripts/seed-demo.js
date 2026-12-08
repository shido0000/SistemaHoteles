#!/usr/bin/env node
/**
 * Seed de demo: crea una cadena de dos hoteles con datos de ejemplo
 * (habitaciones, tarifas, huéspedes, reservas, upsells, plantillas, P&L)
 * para poder evaluar la suite sin configurar nada a mano.
 *
 * Uso: node scripts/seed-demo.js [GATEWAY_URL] [EMAIL] [PASSWORD]
 * Por defecto http://localhost:3017, y crea el usuario admin si no existe.
 */
const GATEWAY = process.argv[2] ?? 'http://localhost:3017';
const EMAIL = process.argv[3] ?? 'admin@demo.es';
const PASSWORD = process.argv[4] ?? 'demo1234';

let TOKEN = null;

async function call(path, { method = 'GET', body, raw = false } = {}) {
  const res = await fetch(`${GATEWAY}${path}`, {
    method,
    headers: {
      'content-type': raw ? 'text/csv' : 'application/json',
      ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {})
    },
    body: body !== undefined ? body : undefined
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return raw ? text : JSON.parse(text);
}

const iso = (d) => d.toISOString().slice(0, 10);
const day = (offset) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return iso(d);
};

async function main() {
  const health = await call('/healthz').catch(() => null);
  if (!health) throw new Error('gateway is not reachable; start the platform first (smoke-platform or docker-compose)');

  const login = await call('/v1/gateway/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: EMAIL, password: PASSWORD })
  }).catch(() => null);

  if (login?.token) {
    TOKEN = login.token;
    console.log(`login ok: ${EMAIL}`);
  } else {
    const created = await call('/gateway/auth/users', {
      method: 'POST',
      body: JSON.stringify({ email: EMAIL, password: PASSWORD, role: 'direccion' })
    });
    console.log(`user created: ${created.email}`);
    const retry = await call('/v1/gateway/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: EMAIL, password: PASSWORD })
    });
    TOKEN = retry.token;
  }

  const existingHotels = await call('/v1/core-pms/hotels');
  if (existingHotels.length > 0) {
    console.log(`skipped: database already has ${existingHotels.length} hotel(s)`);
    return;
  }

  const hotels = [];
  for (const spec of [
    { name: 'Hotel Demo Barcelona', city: 'Barcelona', taxId: 'B12345678', roomsPerFloor: 8, roomTypes: [
      { code: 'STD', name: 'Doble Estándar', maxOccupancy: 3, totalRooms: 16, basePriceCents: 12000 },
      { code: 'SUP', name: 'Doble Superior', maxOccupancy: 3, totalRooms: 8, basePriceCents: 16500 },
      { code: 'STE', name: 'Suite Junior', maxOccupancy: 4, totalRooms: 4, basePriceCents: 24000 }
    ] },
    { name: 'Hotel Demo Sitges', city: 'Sitges', taxId: 'B87654321', roomsPerFloor: 6, roomTypes: [
      { code: 'STD', name: 'Doble Vista Mar', maxOccupancy: 3, totalRooms: 12, basePriceCents: 14000 },
      { code: 'FAM', name: 'Familiar', maxOccupancy: 5, totalRooms: 6, basePriceCents: 21000 }
    ] }
  ]) {
    const result = await call('/v1/core-pms/onboarding', {
      method: 'POST',
      body: JSON.stringify({
        name: spec.name,
        currency: 'EUR',
        taxId: spec.taxId,
        address: 'Passeig de Gràcia 1',
        city: spec.city,
        contactEmail: EMAIL,
        roomsPerFloor: spec.roomsPerFloor,
        roomTypes: spec.roomTypes
      })
    });
    hotels.push(result);
    console.log(`hotel created: ${result.hotel.name} (${result.hotel.id})`);
  }

  const [bcn, sitges] = hotels;

  const guestsCsv = [
    'email,first_name,last_name,phone,language',
    'maria.garcia@example.es,María,García,+34 600 111 222,es',
    'john.smith@example.com,John,Smith,+44 7700 900123,en',
    'claire.dupont@example.fr,Claire,Dupont,+33 6 12 34 56 78,fr',
    'hans.muller@example.de,Hans,Müller,+49 171 2345678,de',
    'lucia.martin@example.es,Lucía,Martín,+34 600 333 444,es'
  ].join('\n');
  await call(`/pms/hotels/${bcn.hotel.id}/import/guests`, { method: 'POST', body: guestsCsv, raw: true });
  await call(`/pms/hotels/${sitges.hotel.id}/import/guests`, { method: 'POST', body: guestsCsv, raw: true });
  console.log('guests imported');

  const stdBcn = bcn.roomTypes.find((rt) => rt.code === 'STD');
  const stdSitges = sitges.roomTypes.find((rt) => rt.code === 'STD');
  const reservationsCsv = [
    'guest_email,room_type_code,check_in,check_out,adults,children,channel',
    'maria.garcia@example.es,STD,' + day(-1) + ',' + day(2) + ',2,0,direct',
    'john.smith@example.com,STD,' + day(0) + ',' + day(3) + ',2,1,booking_com',
    'claire.dupont@example.fr,SUP,' + day(1) + ',' + day(4) + ',2,0,direct',
    'hans.muller@example.de,STE,' + day(2) + ',' + day(6) + ',2,2,expedia'
  ].join('\n');
  await call(`/pms/hotels/${bcn.hotel.id}/import/reservations`, { method: 'POST', body: reservationsCsv, raw: true });

  const reservationsCsvSitges = [
    'guest_email,room_type_code,check_in,check_out,adults,children,channel',
    'lucia.martin@example.es,STD,' + day(0) + ',' + day(2) + ',2,0,direct',
    'maria.garcia@example.es,FAM,' + day(3) + ',' + day(7) + ',2,2,airbnb'
  ].join('\n');
  await call(`/pms/hotels/${sitges.hotel.id}/import/reservations`, { method: 'POST', body: reservationsCsvSitges, raw: true });
  console.log('reservations imported');

  for (const hotel of hotels) {
    await call(`/checkin/hotels/${hotel.hotel.id}/upsells`, {
      method: 'POST',
      body: JSON.stringify({ code: 'PARK', name: 'Parking 24h', description: 'Plaza en parking del hotel', priceCents: 1800 })
    });
    await call(`/checkin/hotels/${hotel.hotel.id}/upsells`, {
      method: 'POST',
      body: JSON.stringify({ code: 'BRKF', name: 'Desayuno buffet', description: 'Desayuno buffet completo', priceCents: 1500 })
    });
    await call(`/messaging/hotels/${hotel.hotel.id}/templates`, {
      method: 'POST',
      body: JSON.stringify({
        code: 'WELCOME',
        channel: 'email',
        subject: 'Bienvenido a ' + hotel.hotel.name,
        body: 'Hola {{guestFirstName}}, tu reserva {{reservationCode}} está confirmada. ¡Te esperamos!',
        triggerEvent: 'reservation.created'
      })
    });
    await call(`/finance/hotels/${hotel.hotel.id}/journal`, {
      method: 'POST',
      body: JSON.stringify({ entryDate: day(0), department: 'rooms', concept: 'Alojamiento (seed)', revenueCents: 450000, costCents: 120000 })
    });
    await call(`/finance/hotels/${hotel.hotel.id}/journal`, {
      method: 'POST',
      body: JSON.stringify({ entryDate: day(0), department: 'fnb', concept: 'Restaurante (seed)', revenueCents: 180000, costCents: 72000 })
    });
  }
  console.log('upsells, templates and P&L seeded');

  const ops = await call(`/ops/hotels/${bcn.hotel.id}/preventive-plans`, {
    method: 'POST',
    body: JSON.stringify({ asset: 'Aire acondicionado', title: 'Revisión filtros AC', everyDays: 90, nextDueAt: day(-1) })
  });
  await call(`/ops/hotels/${bcn.hotel.id}/preventive-plans/run`, { method: 'POST' });
  console.log(`preventive plan ${ops.id} + work order created`);

  const segment = await call(`/crm/hotels/${bcn.hotel.id}/segments`, {
    method: 'POST',
    body: JSON.stringify({ name: 'Repetidores demo', description: 'Huéspedes con más de una estancia' })
  });
  console.log(`segment ${segment.name} created`);

  console.log('\nDemo ready:');
  console.log(`  Admin:      http://localhost:5173  (login ${EMAIL} / ${PASSWORD})`);
  console.log(`  Gateway:    ${GATEWAY}`);
  console.log(`  Hoteles:    ${hotels.map((h) => h.hotel.name).join(' | ')}`);
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
