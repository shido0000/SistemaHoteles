import assert from 'node:assert/strict';
import { test } from 'node:test';

import { blendedOccupancyPct, forecastOccupancy, movingAverage, weekdayFactors, weekdayOf } from '../forecast';

const HISTORY = [
  { date: '2026-06-01', occupiedPct: 80 },
  { date: '2026-06-02', occupiedPct: 60 },
  { date: '2026-06-08', occupiedPct: 80 },
  { date: '2026-06-09', occupiedPct: 60 }
];

test('weekdayOf maps UTC dates to weekday names', () => {
  assert.equal(weekdayOf('2026-06-01'), 'mon');
  assert.equal(weekdayOf('2026-06-07'), 'sun');
  assert.equal(weekdayOf('2026-06-06'), 'sat');
});

test('movingAverage handles windows and empty input', () => {
  assert.deepEqual(movingAverage([10, 20, 30], 2), [10, 15, 25]);
  assert.deepEqual(movingAverage([10], 5), [10]);
  assert.deepEqual(movingAverage([], 3), []);
  assert.deepEqual(movingAverage([10, 20], 0), []);
});

test('weekdayFactors computes per-weekday ratio against overall mean', () => {
  const factors = weekdayFactors(HISTORY);
  assert.ok(Math.abs(factors.mon - 80 / 70) < 1e-9);
  assert.ok(Math.abs(factors.tue - 60 / 70) < 1e-9);
  assert.ok(Math.abs(factors.sat - 1) < 1e-9);
});

test('weekdayFactors returns 1 for unknown days with no history', () => {
  const factors = weekdayFactors([]);
  for (const day of Object.values(factors)) assert.equal(day, 1);
});

test('forecastOccupancy blends overall mean with weekday factors', () => {
  const forecast = forecastOccupancy(HISTORY, ['2026-06-15', '2026-06-16']);
  assert.equal(forecast[0].date, '2026-06-15');
  assert.equal(forecast[0].occupiedPct, 80);
  assert.equal(forecast[1].occupiedPct, 60);
});

test('forecastOccupancy clamps to 0-100', () => {
  const hot = [{ date: '2026-06-01', occupiedPct: 120 }];
  const forecast = forecastOccupancy(hot, ['2026-06-08']);
  assert.equal(forecast[0].occupiedPct, 100);
});

test('blendedOccupancyPct weights current vs forecast', () => {
  assert.equal(blendedOccupancyPct(80, 60), 74);
  assert.equal(blendedOccupancyPct(80, 60, 0.5), 70);
  assert.equal(blendedOccupancyPct(0, 0), 0);
});
