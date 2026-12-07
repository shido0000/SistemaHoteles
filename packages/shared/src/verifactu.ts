import { createHash } from 'node:crypto';

export interface InvoiceFields {
  id: string;
  issuerNif: string;
  issuedAt: string;
  baseCents: number;
}

export function huella(prevHuella: string | null, fields: InvoiceFields): string {
  const prev = prevHuella ?? '';
  return createHash('sha256')
    .update(`${prev}|${fields.id}|${fields.issuerNif}|${fields.issuedAt}|${fields.baseCents}`)
    .digest('hex');
}

export interface UsaliDepartment {
  schedule: 'rooms' | 'f&b' | 'other_operated' | 'undistributed';
  revenueCents: number;
  costCents: number;
}

export interface UsaliScheduleSummary {
  schedule: UsaliDepartment['schedule'];
  revenueCents: number;
  costCents: number;
  profitCents: number;
}

export function usaliSummary(departments: UsaliDepartment[]): {
  schedules: UsaliScheduleSummary[];
  gopCents: number;
} {
  const schedules = new Map<UsaliDepartment['schedule'], UsaliScheduleSummary>();
  for (const dept of departments) {
    const current = schedules.get(dept.schedule) ?? {
      schedule: dept.schedule,
      revenueCents: 0,
      costCents: 0,
      profitCents: 0
    };
    current.revenueCents += dept.revenueCents;
    current.costCents += dept.costCents;
    current.profitCents = current.revenueCents - current.costCents;
    schedules.set(dept.schedule, current);
  }
  const list = Array.from(schedules.values());
  const operated = list.filter((s) => s.schedule !== 'undistributed');
  const undistributed = list.find((s) => s.schedule === 'undistributed');
  const gopCents =
    operated.reduce((acc, s) => acc + s.profitCents, 0) - (undistributed?.costCents ?? 0) - (undistributed?.revenueCents ?? 0);
  return { schedules: list, gopCents };
}
