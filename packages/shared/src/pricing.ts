import type { StayQuote } from './types';

export function parseIsoDate(value: string): Date {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ISO date: ${value}`);
  }
  return date;
}

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(isoDate: string, days: number): string {
  const date = parseIsoDate(isoDate);
  date.setUTCDate(date.getUTCDate() + days);
  return toIsoDate(date);
}

export function nightsBetween(checkIn: string, checkOut: string): string[] {
  const start = parseIsoDate(checkIn);
  const end = parseIsoDate(checkOut);
  if (end <= start) {
    throw new Error('checkOut must be after checkIn');
  }
  const nights: string[] = [];
  const cursor = new Date(start);
  while (cursor < end) {
    nights.push(toIsoDate(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return nights;
}

export function quoteStay(
  basePriceCents: number,
  checkIn: string,
  checkOut: string,
  currency: string
): StayQuote {
  const nights = nightsBetween(checkIn, checkOut);
  return {
    nights: nights.length,
    subtotalCents: nights.length * basePriceCents,
    currency
  };
}
