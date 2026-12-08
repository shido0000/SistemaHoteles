import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCipheriv, createHmac } from 'node:crypto';

import {
  redsysInitPayment,
  verifyRedsysNotification,
  decodeNotification,
  isApprovedResponse,
  buildMerchantParameters
} from '../redsys';
import { verifyStripeSignature, stripeSignatureHeader } from '../stripe';

const SECRET = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function deriveKey(order: string): Buffer {
  const raw = Buffer.from(SECRET, 'base64');
  const cipher = createCipheriv('des-ede3', raw.length === 16 ? Buffer.concat([raw, raw.slice(0, 8)]) : raw.slice(0, 24), null);
  return Buffer.concat([cipher.update(order, 'utf8'), cipher.final()]);
}

test('redsys init produces deterministic HMAC_SHA256_V1 signature', () => {
  const a = redsysInitPayment(SECRET, {
    order: 'ABC123',
    amountCents: 12500,
    currency: '978',
    merchantCode: '999008881',
    terminal: '1',
    transactionType: '0'
  });
  const b = redsysInitPayment(SECRET, {
    order: 'ABC123',
    amountCents: 12500,
    currency: '978',
    merchantCode: '999008881',
    terminal: '1',
    transactionType: '0'
  });
  assert.equal(a.signatureVersion, 'HMAC_SHA256_V1');
  assert.equal(a.signature, b.signature);
  const params = JSON.parse(Buffer.from(a.merchantParameters.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  assert.equal(params.DS_MERCHANT_AMOUNT, '12500');
  assert.equal(params.DS_MERCHANT_ORDER, 'ABC123');
});

test('redsys notification verification accepts valid and rejects tampered', () => {
  const notification = JSON.stringify({
    Ds_Order: 'ORDER1',
    Ds_Amount: '5000',
    Ds_Response: '0000',
    Ds_MerchantCode: '999008881',
    Ds_Date: '01/01/2026',
    Ds_AuthorisationCode: '123456'
  });
  const merchantParameters = b64url(Buffer.from(notification, 'utf8'));
  const sig = b64url(createHmac('sha256', deriveKey('ORDER1')).update(merchantParameters).digest());
  assert.ok(verifyRedsysNotification(SECRET, merchantParameters, sig));
  assert.equal(verifyRedsysNotification(SECRET, merchantParameters, 'AAAA'), false);
  const tamperedLast = sig.endsWith('A') ? 'B' : 'A';
  assert.equal(verifyRedsysNotification(SECRET, merchantParameters, sig.slice(0, -1) + tamperedLast), false);
  const decoded = decodeNotification(merchantParameters);
  assert.equal(decoded.order, 'ORDER1');
  assert.equal(decoded.amountCents, 5000);
  assert.ok(isApprovedResponse(0));
  assert.ok(isApprovedResponse(99));
  assert.equal(isApprovedResponse(100), false);
  assert.ok(
    buildMerchantParameters({ order: 'X', amountCents: 1, currency: '978', merchantCode: 'M', terminal: '1', transactionType: '0' })
      .length > 0
  );
});

test('stripe signature verification honors tolerance and tampering', () => {
  const secret = 'whsec_test';
  const payload = JSON.stringify({ type: 'payment_intent.succeeded' });
  const header = stripeSignatureHeader(secret, payload, Math.floor(Date.now() / 1000));
  assert.equal(verifyStripeSignature(secret, payload, header).valid, true);
  const oldHeader = stripeSignatureHeader(secret, payload, Math.floor(Date.now() / 1000) - 3600);
  assert.equal(verifyStripeSignature(secret, payload, oldHeader).valid, false);
  assert.equal(verifyStripeSignature(secret, payload + ' ', header).valid, false);
  assert.equal(verifyStripeSignature('whsec_other', payload, header).valid, false);
  assert.equal(verifyStripeSignature(secret, payload, 't=123').valid, false);
});
