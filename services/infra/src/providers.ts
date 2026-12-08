import { randomInt } from 'node:crypto';

export interface LockCredential {
  mode: 'real' | 'mock';
  provider: 'salto' | 'assa' | 'mock';
  pin: string;
  validFrom: string;
  validUntil: string;
  ref?: string;
}

async function postJson(url: string, token: string | null, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}

export async function issueLockCredential(roomNumber: string, validFrom: string, validUntil: string): Promise<LockCredential> {
  const saltoUrl = process.env.SALTO_SPACE_URL;
  const saltoKey = process.env.SALTO_API_KEY;
  const assaUrl = process.env.ASSA_ABLOY_URL;
  const assaKey = process.env.ASSA_ABLOY_API_KEY;
  const pin = String(randomInt(100000, 999999));
  const base = { pin, validFrom, validUntil };
  try {
    if (saltoUrl && saltoKey) {
      const { status, json } = await postJson(`${saltoUrl.replace(/\/$/, '')}/keys/pin`, saltoKey, {
        room: roomNumber,
        pin,
        validFrom,
        validUntil
      });
      if (status >= 200 && status < 300) {
        return { mode: 'real', provider: 'salto', ref: String(json.keyId ?? json.id ?? ''), ...base };
      }
    }
    if (assaUrl && assaKey) {
      const { status, json } = await postJson(`${assaUrl.replace(/\/$/, '')}/v1/mobilekeys`, assaKey, {
        endpointId: process.env.ASSA_ABLOY_ENDPOINT_ID,
        room: roomNumber,
        validFrom,
        validUntil
      });
      if (status >= 200 && status < 300) {
        return { mode: 'real', provider: 'assa', ref: String(json.keyId ?? json.id ?? ''), ...base };
      }
    }
  } catch {
    return { mode: 'mock', provider: 'mock', ...base };
  }
  return { mode: 'mock', provider: 'mock', ...base };
}

export type BmsMode = 'comfort' | 'eco' | 'unoccupied' | 'off';

export async function setBmsState(roomNumber: string, mode: BmsMode): Promise<{ mode: 'real' | 'mock'; endpoint: string; applied: BmsMode }> {
  const endpoint = process.env.BMS_ENDPOINT;
  if (!endpoint) {
    return { mode: 'mock', endpoint: 'mock-knx', applied: mode };
  }
  const res = await fetch(`${endpoint.replace(/\/$/, '')}/rooms/${encodeURIComponent(roomNumber)}/mode`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode })
  });
  if (!res.ok) throw new Error(`bms ${res.status}`);
  return { mode: 'real', endpoint, applied: mode };
}
