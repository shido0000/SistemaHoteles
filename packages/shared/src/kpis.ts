export function safeDiv(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return numerator / denominator;
}

export function adrCents(roomRevenueCents: number, roomsSold: number): number | null {
  const adr = safeDiv(roomRevenueCents, roomsSold);
  return adr === null ? null : Math.round(adr);
}

export function revparCents(roomRevenueCents: number, roomsAvailable: number): number | null {
  const revpar = safeDiv(roomRevenueCents, roomsAvailable);
  return revpar === null ? null : Math.round(revpar);
}

export function occupancyPct(roomsSold: number, roomsAvailable: number): number | null {
  const ratio = safeDiv(roomsSold, roomsAvailable);
  return ratio === null ? null : Math.round(ratio * 10000) / 100;
}

export function gopparCents(gopCents: number, roomsAvailable: number): number | null {
  const value = safeDiv(gopCents, roomsAvailable);
  return value === null ? null : Math.round(value);
}
