import type { NightAvailability } from './types';

const BLOCKING_STATUSES = new Set(['pending', 'confirmed', 'checked_in']);

export function overlapCount(
  checkIn: string,
  checkOut: string,
  night: string
): boolean {
  return checkIn <= night && checkOut > night;
}

export function countBookedNights(
  reservations: Array<{ checkIn: string; checkOut: string; status: string }>,
  night: string
): number {
  return reservations.filter(
    (r) => BLOCKING_STATUSES.has(r.status) && overlapCount(r.checkIn, r.checkOut, night)
  ).length;
}

export function computeNightlyAvailability(
  nights: string[],
  totalRooms: number,
  reservations: Array<{ checkIn: string; checkOut: string; status: string }>
): NightAvailability[] {
  return nights.map((date) => {
    const booked = countBookedNights(reservations, date);
    return {
      date,
      total: totalRooms,
      booked,
      available: Math.max(totalRooms - booked, 0)
    };
  });
}

export function hasAvailability(
  nights: string[],
  totalRooms: number,
  reservations: Array<{ checkIn: string; checkOut: string; status: string }>
): boolean {
  return nights.every((night) => countBookedNights(reservations, night) < totalRooms);
}
