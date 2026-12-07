export const IEET_RATES_EUR_PER_PERSON_NIGHT: Record<string, number> = {
  '5': 3.5,
  '4': 2.5,
  '3': 1.7,
  '2': 1.2,
  '1': 1.2,
  apartment: 2.5,
  aparthotel: 2.5,
  hostal: 1.2,
  campsite: 1.0
};

export const IVA_LODGING_PCT = 10;
export const IVA_FNB_PCT = 10;
export const IVA_SPA_PCT = 21;

export function ieetCents(category: string, nights: number, guests: number, exemptGuests = 0): number {
  const rate = IEET_RATES_EUR_PER_PERSON_NIGHT[category];
  if (rate === undefined) {
    throw new Error(`unknown IEET category: ${category}`);
  }
  if (nights < 0 || guests < 0 || exemptGuests < 0 || exemptGuests > guests) {
    throw new Error('invalid IEET inputs');
  }
  const chargeable = (guests - exemptGuests) * nights;
  return Math.round(rate * 100 * chargeable);
}

export function ivaCents(baseCents: number, pct: number): number {
  if (baseCents < 0 || pct < 0) throw new Error('invalid IVA inputs');
  return Math.round((baseCents * pct) / 100);
}
