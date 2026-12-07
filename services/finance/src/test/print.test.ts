import assert from 'node:assert/strict';
import { test } from 'node:test';

import { invoiceHtml } from '../print';

test('invoiceHtml renders legal fields and totals', () => {
  const html = invoiceHtml({
    number: 'F-2025-000001',
    series: 'F',
    number_seq: 1,
    kind: 'invoice',
    status: 'issued',
    reservation_code: 'RES-1',
    issued_at: '2025-06-01T10:00:00Z',
    base_cents: 10000,
    iva_cents: 1000,
    ieet_cents: 250,
    total_cents: 11250,
    issuer_nif: 'B12345678',
    huella: 'abc'
  });
  assert.match(html, /FACTURA F-1/);
  assert.match(html, /F-2025-000001/);
  assert.match(html, /B12345678/);
  assert.match(html, /112\.50 EUR/);
  assert.match(html, /10%/);
  assert.match(html, /RES-1/);
});

test('invoiceHtml marks rectifications', () => {
  const html = invoiceHtml({
    number: 'R-2025-000001',
    series: 'R',
    number_seq: 1,
    kind: 'rectification',
    status: 'issued',
    reservation_code: 'RES-1',
    issued_at: '2025-06-02T10:00:00Z',
    base_cents: -10000,
    iva_cents: -1000,
    ieet_cents: -250,
    total_cents: -11250,
    issuer_nif: 'B12345678',
    huella: 'def'
  });
  assert.match(html, /RECTIFICATIVA/);
  assert.match(html, /A ABONAR/);
});

test('invoiceHtml escapes HTML in user-provided fields', () => {
  const html = invoiceHtml({
    number: '<script>',
    reservation_code: 'RES<b>',
    issued_at: '2025-06-01',
    base_cents: 0,
    iva_cents: 0,
    ieet_cents: 0,
    total_cents: 0,
    issuer_nif: 'B12345678',
    huella: 'x'
  });
  assert.ok(!html.includes('<script>'));
  assert.match(html, /&lt;script&gt;/);
});
