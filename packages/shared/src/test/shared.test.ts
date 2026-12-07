import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addDays, nightsBetween, quoteStay } from '../pricing';
import { computeNightlyAvailability, countBookedNights, hasAvailability } from '../availability';
import { NotFoundError } from '../errors';

test('nightsBetween returns nightly dates exclusive of checkout', () => {
  const nights = nightsBetween('2025-03-10', '2025-03-13');
  assert.deepEqual(nights, ['2025-03-10', '2025-03-11', '2025-03-12']);
});

test('nightsBetween rejects inverted ranges', () => {
  assert.throws(() => nightsBetween('2025-03-13', '2025-03-10'));
});

test('addDays crosses month boundaries', () => {
  assert.equal(addDays('2025-01-31', 1), '2025-02-01');
});

test('quoteStay multiplies base price per night', () => {
  const quote = quoteStay(12000, '2025-03-10', '2025-03-13', 'EUR');
  assert.deepEqual(quote, { nights: 3, subtotalCents: 36000, currency: 'EUR' });
});

test('countBookedNights ignores cancelled and checked_out reservations', () => {
  const reservations = [
    { checkIn: '2025-03-10', checkOut: '2025-03-12', status: 'confirmed' },
    { checkIn: '2025-03-10', checkOut: '2025-03-12', status: 'cancelled' },
    { checkIn: '2025-03-09', checkOut: '2025-03-13', status: 'checked_in' },
    { checkIn: '2025-03-12', checkOut: '2025-03-14', status: 'confirmed' }
  ];
  assert.equal(countBookedNights(reservations, '2025-03-10'), 2);
  assert.equal(countBookedNights(reservations, '2025-03-12'), 2);
  assert.equal(countBookedNights(reservations, '2025-03-14'), 0);
});

test('computeNightlyAvailability never reports negative availability', () => {
  const reservations = [
    { checkIn: '2025-03-10', checkOut: '2025-03-20', status: 'confirmed' },
    { checkIn: '2025-03-10', checkOut: '2025-03-20', status: 'checked_in' }
  ];
  const nights = ['2025-03-10', '2025-03-11', '2025-03-19'];
  const result = computeNightlyAvailability(nights, 1, reservations);
  assert.deepEqual(
    result.map((n) => n.available),
    [0, 0, 0]
  );
  assert.equal(hasAvailability(nights, 1, reservations), false);
});

test('hasAvailability passes when every night has a free room', () => {
  const reservations = [{ checkIn: '2025-03-11', checkOut: '2025-03-12', status: 'confirmed' }];
  assert.equal(hasAvailability(['2025-03-10', '2025-03-12'], 2, reservations), true);
});

test('AppError carries status code and code', () => {
  const err = NotFoundError('reservation not found');
  assert.equal(err.statusCode, 404);
  assert.equal(err.code, 'not_found');
});
