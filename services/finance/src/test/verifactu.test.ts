import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildVerifactuXml, parseVerifactuCsv } from '../verifactu';

const invoice = {
  number: 'F-2026-000001',
  issuer_nif: 'B12345678',
  issued_at: '2026-03-01T10:00:00Z',
  base_cents: 10000,
  iva_cents: 1000,
  ieet_cents: 250,
  total_cents: 11250,
  huella: 'HUELLA-1',
  prev_huella: null,
  kind: 'invoice'
};

test('verifactu xml contains RegistroAlta fields and chained fingerprint', () => {
  const xml = buildVerifactuXml(invoice, null);
  assert.match(xml, /RegFactuSistemaFacturacion/);
  assert.match(xml, /<sf:NumSerieFactura>F-2026-000001<\/sf:NumSerieFactura>/);
  assert.match(xml, /<sf:FechaExpedicion>2026-03-01<\/sf:FechaExpedicion>/);
  assert.match(xml, /<sf:TipoFactura>F1<\/sf:TipoFactura>/);
  assert.match(xml, /<sf:ImporteTotal>112\.50<\/sf:ImporteTotal>/);
  assert.match(xml, /<sf:Huella>HUELLA-1<\/sf:Huella>/);
  assert.match(xml, /<sf:PrimerRegistro>S<\/sf:PrimerRegistro>/);
});

test('verifactu xml chains to previous fingerprint and marks rectification', () => {
  const xml = buildVerifactuXml({ ...invoice, kind: 'rectification', number: 'R-2026-000001' }, 'HUELLA-0');
  assert.match(xml, /<sf:TipoFactura>R1<\/sf:TipoFactura>/);
  assert.match(xml, /<sf:Huella>HUELLA-0<\/sf:Huella>/);
  assert.doesNotMatch(xml, /<sf:PrimerRegistro>S<\/sf:PrimerRegistro>/);
});

test('verifactu csv response parsing extracts estado', () => {
  const parsed = parseVerifactuCsv('CSV123456;correcto;\n');
  assert.equal(parsed.csv, 'CSV123456;correcto;');
  assert.equal(parsed.estado, 'correcto');
  assert.equal(parseVerifactuCsv('x').estado, 'desconocido');
});
