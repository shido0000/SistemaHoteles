import { createCipheriv, createDecipheriv, createHmac, timingSafeEqual } from 'node:crypto';

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(value: string): Buffer {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(base64, 'base64');
}

function deriveKey(secretKey: Buffer, order: string): Buffer {
  let key = secretKey;
  if (key.length === 16) key = Buffer.concat([key, key.slice(0, 8)]);
  else if (key.length > 24) key = key.slice(0, 24);
  const cipher = createCipheriv('des-ede3', key, null);
  return Buffer.concat([cipher.update(order, 'utf8'), cipher.final()]);
}

export interface RedsysMerchantParams {
  order: string;
  amountCents: number;
  currency: string;
  merchantCode: string;
  terminal: string;
  transactionType: string;
  urlOk?: string;
  urlKo?: string;
  notificationUrl?: string;
  pan?: string;
  expiryDate?: string;
  cvv?: string;
}

export function buildMerchantParameters(input: RedsysMerchantParams): string {
  const params: Record<string, string> = {
    DS_MERCHANT_AMOUNT: String(input.amountCents),
    DS_MERCHANT_ORDER: input.order,
    DS_MERCHANT_MERCHANTCODE: input.merchantCode,
    DS_MERCHANT_CURRENCY: input.currency,
    DS_MERCHANT_TRANSACTIONTYPE: input.transactionType,
    DS_MERCHANT_TERMINAL: input.terminal
  };
  if (input.urlOk) params.DS_MERCHANT_URLOK = input.urlOk;
  if (input.urlKo) params.DS_MERCHANT_URLKO = input.urlKo;
  if (input.notificationUrl) params.DS_MERCHANT_MERCHANTURL = input.notificationUrl;
  if (input.pan) {
    params.DS_MERCHANT_PAN = input.pan;
    params.DS_MERCHANT_EXPIRYDATE = input.expiryDate ?? '';
    params.DS_MERCHANT_CVV2 = input.cvv ?? '';
  }
  return b64url(Buffer.from(JSON.stringify(params), 'utf8'));
}

export interface RedsysFormParams {
  signatureVersion: string;
  merchantParameters: string;
  signature: string;
}

export function redsysInitPayment(secretKeyBase64: string, input: RedsysMerchantParams): RedsysFormParams {
  const merchantParameters = buildMerchantParameters(input);
  const key = deriveKey(Buffer.from(secretKeyBase64, 'base64'), input.order);
  const signature = b64url(createHmac('sha256', key).update(merchantParameters).digest());
  return { signatureVersion: 'HMAC_SHA256_V1', merchantParameters, signature };
}

export interface RedsysNotification {
  order: string;
  amountCents: number;
  responseCode: number;
  merchantCode: string;
  date: string;
  authorisationCode: string | null;
}

export function decodeNotification(merchantParameters: string): RedsysNotification {
  const json = JSON.parse(b64urlDecode(merchantParameters).toString('utf8')) as Record<string, string>;
  return {
    order: json.Ds_Order,
    amountCents: Number(json.Ds_Amount),
    responseCode: Number(json.Ds_Response),
    merchantCode: json.Ds_MerchantCode,
    date: json.Ds_Date,
    authorisationCode: json.Ds_AuthorisationCode ?? null
  };
}

export function verifyRedsysNotification(
  secretKeyBase64: string,
  merchantParameters: string,
  signature: string
): boolean {
  const expected = b64url(
    createHmac('sha256', deriveKey(Buffer.from(secretKeyBase64, 'base64'), decodeNotification(merchantParameters).order))
      .update(merchantParameters)
      .digest()
  );
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function isApprovedResponse(responseCode: number): boolean {
  return responseCode >= 0 && responseCode < 100;
}
