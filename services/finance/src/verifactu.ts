import { randomUUID } from 'node:crypto';
import https from 'node:https';
import fs from 'node:fs';

export interface VerifactuInvoice {
  number: string;
  issuer_nif: string;
  issued_at: string | Date;
  base_cents: number | string;
  iva_cents: number | string;
  ieet_cents: number | string;
  total_cents: number | string;
  huella: string;
  prev_huella: string | null;
  kind: string;
}

function esc(value: unknown): string {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function money(cents: number | string): string {
  return (Number(cents) / 100).toFixed(2);
}

export function buildVerifactuXml(invoice: VerifactuInvoice, prevHuella: string | null): string {
  const issuedDate = (invoice.issued_at instanceof Date ? invoice.issued_at.toISOString() : new Date(invoice.issued_at).toISOString()).slice(0, 10);
  const tipoFactura = invoice.kind === 'rectification' ? 'R1' : 'F1';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sf="https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tike/cont/ws/SuministroLR.xsd">',
    '  <env:Body>',
    '    <sf:RegFactuSistemaFacturacion>',
    '      <sf:Cabecera>',
    '        <sf:ObligadoEmision>',
    `          <sf:NombreRazon>EMISOR-${esc(invoice.issuer_nif)}</sf:NombreRazon>`,
    `          <sf:NIF>${esc(invoice.issuer_nif)}</sf:NIF>`,
    '        </sf:ObligadoEmision>',
    '        <sf:RemisionVoluntaria>S</sf:RemisionVoluntaria>',
    '        <sf:IDVersion>1.0</sf:IDVersion>',
    '      </sf:Cabecera>',
    '      <sf:RegistroAlta>',
    '        <sf:IDFactura>',
    `          <sf:IDEmisorFactura>${esc(invoice.issuer_nif)}</sf:IDEmisorFactura>`,
    `          <sf:NumSerieFactura>${esc(invoice.number)}</sf:NumSerieFactura>`,
    `          <sf:FechaExpedicion>${esc(issuedDate)}</sf:FechaExpedicion>`,
    '        </sf:IDFactura>',
    `          <sf:NombreRazon>Cliente reserva</sf:NombreRazon>`,
    `        <sf:TipoFactura>${tipoFactura}</sf:TipoFactura>`,
    `        <sf:CuotaTotal>${esc(money(Number(invoice.iva_cents) + Number(invoice.ieet_cents)))}</sf:CuotaTotal>`,
    `        <sf:ImporteTotal>${esc(money(invoice.total_cents))}</sf:ImporteTotal>`,
    `        <sf:Huella>${esc(invoice.huella)}</sf:Huella>`,
    '        <sf:Encadenamiento>',
    prevHuella
      ? `          <sf:RegistroAnterior><sf:Huella>${esc(prevHuella)}</sf:Huella></sf:RegistroAnterior>`
      : '          <sf:PrimerRegistro>S</sf:PrimerRegistro>',
    '        </sf:Encadenamiento>',
    '        <sf:SistemaInformacion>',
    '          <sf:NombreRazon>SistemaHoteles</sf:NombreRazon>',
    '          <sf:NIF>00000000E</sf:NIF>',
    '          <sf:IdSistemaInformatico>SISTEMA-HOTELES-PMS</sf:IdSistemaInformatico>',
    '          <sf:Version>1.0</sf:Version>',
    '          <sf:NumeroInstalacion>1</sf:NumeroInstalacion>',
    '          <sf:TipoUsoPosibleSoloVerifactu>N</sf:TipoUsoPosibleSoloVerifactu>',
    '          <sf:TipoUsoPosibleMultiOT>S</sf:TipoUsoPosibleMultiOT>',
    '          <sf:IndicadorMultiplesOT>S</sf:IndicadorMultiplesOT>',
    '        </sf:SistemaInformacion>',
    '      </sf:RegistroAlta>',
    '    </sf:RegFactuSistemaFacturacion>',
    '  </env:Body>',
    '</env:Envelope>'
  ].join('\n');
}

export function parseVerifactuCsv(csv: string): { csv: string; estado: string } {
  const lines = csv
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return { csv: '', estado: 'desconocido' };
  const headerIdx = lines.findIndex((l) => l.split(';').some((c) => c.toLowerCase() === 'estado'));
  if (headerIdx >= 0) {
    const header = lines[headerIdx].split(';');
    const idx = header.findIndex((c) => c.toLowerCase() === 'estado');
    const dataLine = lines[headerIdx + 1] ?? '';
    return { csv: dataLine, estado: dataLine.split(';')[idx] ?? 'desconocido' };
  }
  const cols = lines[0].split(';');
  return { csv: lines[0], estado: cols[1] ?? 'desconocido' };
}

function mtlsAgent(certPath?: string, keyPath?: string): https.Agent | undefined {
  if (!certPath || !keyPath) return undefined;
  return new https.Agent({
    cert: fs.readFileSync(certPath),
    key: fs.readFileSync(keyPath),
    rejectUnauthorized: true
  });
}

function postXml(url: string, xml: string, agent: https.Agent | undefined): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = https.request(
      {
        hostname: target.hostname,
        port: target.port || 443,
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        headers: { 'content-type': 'application/soap+xml; charset=utf-8', 'content-length': Buffer.byteLength(xml) },
        agent
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      }
    );
    req.on('error', reject);
    req.write(xml);
    req.end();
  });
}

export async function sendVerifactu(xml: string): Promise<{ mode: 'real' | 'mock'; csv: string; estado: string }> {
  const endpoint = process.env.VERIFACTU_ENDPOINT;
  if (!endpoint) {
    return { mode: 'mock', csv: `MOCK-${randomUUID().toUpperCase()}`, estado: 'correcto' };
  }
  const agent = mtlsAgent(process.env.VERIFACTU_CERT_PATH, process.env.VERIFACTU_CERT_KEY_PATH);
  const res = await postXml(endpoint, xml, agent);
  if (res.status < 200 || res.status >= 300) throw new Error(`verifactu ${res.status}: ${res.body.slice(0, 300)}`);
  return { mode: 'real', ...parseVerifactuCsv(res.body) };
}
