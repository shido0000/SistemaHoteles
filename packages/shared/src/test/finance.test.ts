import assert from 'node:assert/strict';
import { test } from 'node:test';

import { IEET_RATES_EUR_PER_PERSON_NIGHT, ieetCents, ivaCents } from '../ieet';
import { adrCents, occupancyPct, revparCents, gopparCents } from '../kpis';
import { huella, usaliSummary } from '../verifactu';

test('IEET rate table covers hotel categories', () => {
  assert.equal(IEET_RATES_EUR_PER_PERSON_NIGHT['5'], 3.5);
  assert.equal(IEET_RATES_EUR_PER_PERSON_NIGHT['4'], 2.5);
  assert.equal(IEET_RATES_EUR_PER_PERSON_NIGHT['3'], 1.7);
});

test('IEET charges per chargeable person-night', () => {
  const category = '4';
  assert.equal(ieetCents(category, 3, 2), 3 * 2 * 250);
  assert.equal(ieetCents(category, 1, 2, 1), 250);
});

test('IEET rejects unknown categories and invalid inputs', () => {
  assert.throws(() => ieetCents('7', 1, 1));
  assert.throws(() => ieetCents('4', 1, 1, 2));
  assert.throws(() => ieetCents('4', -1, 1));
});

test('IVA rounds to cents', () => {
  assert.equal(ivaCents(10000, 10), 1000);
  assert.equal(ivaCents(999, 10), 100);
});

test('hotel KPIs handle empty denominators', () => {
  assert.equal(adrCents(45000, 3), 15000);
  assert.equal(adrCents(45000, 0), null);
  assert.equal(revparCents(45000, 5), 9000);
  assert.equal(occupancyPct(3, 5), 60);
  assert.equal(gopparCents(20000, 5), 4000);
});

test('Verifactu hash chain links invoices', () => {
  const h1 = huella(null, { id: 'F-1', issuerNif: 'B12345678', issuedAt: '2026-01-01', baseCents: 10000 });
  const h2 = huella(h1, { id: 'F-2', issuerNif: 'B12345678', issuedAt: '2026-01-02', baseCents: 20000 });
  assert.equal(h1, huella(null, { id: 'F-1', issuerNif: 'B12345678', issuedAt: '2026-01-01', baseCents: 10000 }));
  assert.notEqual(h1, h2);
  assert.equal(h2.length, 64);
});

test('USALI summary computes departmental profit and GOP', () => {
  const { schedules, gopCents } = usaliSummary([
    { schedule: 'rooms', revenueCents: 100000, costCents: 30000 },
    { schedule: 'f&b', revenueCents: 50000, costCents: 40000 },
    { schedule: 'undistributed', revenueCents: 0, costCents: 20000 }
  ]);
  const rooms = schedules.find((s) => s.schedule === 'rooms');
  const fb = schedules.find((s) => s.schedule === 'f&b');
  assert.equal(rooms?.profitCents, 70000);
  assert.equal(fb?.profitCents, 10000);
  assert.equal(gopCents, 60000);
});
