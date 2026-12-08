import { createHmac, timingSafeEqual } from 'node:crypto';

const STRIPE_API = process.env.STRIPE_API_BASE ?? 'https://api.stripe.com/v1';

export interface StripePaymentIntent {
  id: string;
  client_secret: string;
  status: string;
}

export async function stripeCreatePaymentIntent(
  secretKey: string,
  amountCents: number,
  currency: string,
  metadata: Record<string, string>
): Promise<{ intent: StripePaymentIntent } | { error: string }> {
  const form = new URLSearchParams();
  form.set('amount', String(amountCents));
  form.set('currency', currency.toLowerCase());
  form.set('automatic_payment_methods[enabled]', 'true');
  for (const [key, value] of Object.entries(metadata)) {
    form.set(`metadata[${key}]`, value);
  }
  const res = await fetch(`${STRIPE_API}/payment_intents`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${secretKey}`,
      'content-type': 'application/x-www-form-urlencoded'
    },
    body: form
  });
  const json = (await res.json()) as StripePaymentIntent & { error?: { message: string } };
  if (!res.ok) return { error: json.error?.message ?? `stripe ${res.status}` };
  return { intent: { id: json.id, client_secret: json.client_secret, status: json.status } };
}

export function verifyStripeSignature(
  webhookSecret: string,
  payload: string,
  signatureHeader: string,
  toleranceSeconds = 300
): { valid: boolean; reason?: string } {
  const parts = signatureHeader.split(',').reduce<Record<string, string[]>>((acc, part) => {
    const [key, value] = part.split('=');
    if (!key || !value) return acc;
    (acc[key] ??= []).push(value);
    return acc;
  }, {});
  const timestamp = parts.t?.[0];
  const signatures = parts.v1 ?? [];
  if (!timestamp || signatures.length === 0) return { valid: false, reason: 'missing signature elements' };
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > toleranceSeconds) return { valid: false, reason: 'timestamp outside tolerance' };
  const expected = createHmac('sha256', webhookSecret).update(`${timestamp}.${payload}`).digest('hex');
  const expectedBuf = Buffer.from(expected);
  const ok = signatures.some((sig) => {
    const sigBuf = Buffer.from(sig);
    return sigBuf.length === expectedBuf.length && timingSafeEqual(sigBuf, expectedBuf);
  });
  return ok ? { valid: true } : { valid: false, reason: 'signature mismatch' };
}

export function stripeSignatureHeader(webhookSecret: string, payload: string, timestampSeconds?: number): string {
  const t = timestampSeconds ?? Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', webhookSecret).update(`${t}.${payload}`).digest('hex');
  return `t=${t},v1=${v1}`;
}
