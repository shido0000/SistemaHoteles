export interface OccupancyPoint {
  date: string;
  occupiedPct: number;
}

const WEEKDAY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export function weekdayOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return WEEKDAY[d.getUTCDay()];
}

export function movingAverage(values: number[], window: number): number[] {
  if (values.length === 0 || window < 1) return [];
  const out: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const start = Math.max(0, i - window + 1);
    const slice = values.slice(start, i + 1);
    out.push(slice.reduce((a, b) => a + b, 0) / slice.length);
  }
  return out;
}

export function weekdayFactors(history: OccupancyPoint[]): Record<string, number> {
  const overall = history.length ? history.reduce((a, p) => a + p.occupiedPct, 0) / history.length : 0;
  const sums = new Map<string, { total: number; count: number }>();
  for (const point of history) {
    const day = weekdayOf(point.date);
    const current = sums.get(day) ?? { total: 0, count: 0 };
    current.total += point.occupiedPct;
    current.count += 1;
    sums.set(day, current);
  }
  const factors: Record<string, number> = {};
  for (const day of WEEKDAY) {
    const stats = sums.get(day);
    factors[day] = stats && stats.count > 0 && overall > 0 ? stats.total / stats.count / overall : 1;
  }
  return factors;
}

export function forecastOccupancy(history: OccupancyPoint[], futureDates: string[]): OccupancyPoint[] {
  const overall = history.length ? history.reduce((a, p) => a + p.occupiedPct, 0) / history.length : 0;
  const factors = weekdayFactors(history);
  return futureDates.map((date) => {
    const predicted = Math.min(100, Math.max(0, overall * factors[weekdayOf(date)]));
    return { date, occupiedPct: Math.round(predicted * 100) / 100 };
  });
}

export function blendedOccupancyPct(currentPct: number, forecastPct: number, currentWeight = 0.7): number {
  return Math.round((currentPct * currentWeight + forecastPct * (1 - currentWeight)) * 100) / 100;
}
