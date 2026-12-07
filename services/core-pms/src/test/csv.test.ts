import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseGuestsCsv, parseReservationsCsv, parseCsv } from '../routes/csv';

test('parseCsv handles quoted commas and both separators', () => {
  const rows = parseCsv('a,"b,c";d\n"e""x",f,g');
  assert.deepEqual(rows[0], ['a', 'b,c', 'd']);
  assert.deepEqual(rows[1], ['e"x', 'f', 'g']);
});

test('parseGuestsCsv maps columns and defaults language', () => {
  const { rows, errors } = parseGuestsCsv(
    'email,first_name,last_name,phone,language\nana@example.es,Ana,López,+34 600,es\npedro@example.com,Pedro,Gómez,,'
  );
  assert.equal(errors.length, 0);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].email, 'ana@example.es');
  assert.equal(rows[1].language, 'es');
  assert.equal(rows[1].phone, null);
});

test('parseGuestsCsv reports invalid rows without throwing', () => {
  const { rows, errors } = parseGuestsCsv('email,first_name,last_name\nbad,Name\nok@example.com,Ok,Name');
  assert.equal(rows.length, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /row 2/);
});

test('parseGuestsCsv requires first_name and last_name headers', () => {
  assert.throws(() => parseGuestsCsv('email,phone\nx@example.com,1'), /first_name/);
});

test('parseReservationsCsv validates dates and channels', () => {
  const { rows, errors } = parseReservationsCsv(
    'guest_email,room_type_code,check_in,check_out,adults,children,channel,total_cents\n' +
      'a@example.com,STD,2025-06-01,2025-06-03,2,0,direct,25000\n' +
      'b@example.com,SUP,2025-06-01,2025-06-01,2,0,direct,\n' +
      'c@example.com,STD,2025-06-01,2025-06-03,2,0,unknown_channel,'
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].totalCents, 25000);
  assert.equal(errors.length, 2);
});

test('parseReservationsCsv prices fall back to rate plan (null total)', () => {
  const { rows } = parseReservationsCsv(
    'guest_email,room_type_code,check_in,check_out\na@example.com,STD,2025-06-01,2025-06-03'
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].totalCents, null);
  assert.equal(rows[0].adults, 2);
});
