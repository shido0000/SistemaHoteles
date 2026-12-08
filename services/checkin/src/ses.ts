import { randomUUID } from 'node:crypto';
import https from 'node:https';
import fs from 'node:fs';

export interface SesTraveller {
  reservationCode: string;
  checkInDate: string;
  docType: string;
  docNumber: string;
  firstName: string;
  lastName: string;
  nationality: string;
  birthdate: string;
}

function esc(value: unknown): string {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function buildSesXml(traveller: SesTraveller, hotelCode: string): string {
  const tipoDoc = traveller.docType === 'dni' ? 'D' : traveller.docType === 'pasaporte' ? 'P' : traveller.docType === 'nie' ? 'N' : 'O';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<SCES_XML xmlns="http://www.guardiacivil.es/SCES">',
    '  <Solicitud>',
    `    <CodigoEstablecimiento>${esc(hotelCode)}</CodigoEstablecimiento>`,
    `    <CodigoOperacion>${esc(randomUUID())}</CodigoOperacion>`,
    '    <TipoOperacion>ALTA</TipoOperacion>',
    `    <FechaEntrada>${esc(traveller.checkInDate)}</FechaEntrada>`,
    '    <Viajeros>',
    '      <Viajero>',
    `        <TipoDocumento>${tipoDoc}</TipoDocumento>`,
    `        <NumDocumento>${esc(traveller.docNumber)}</NumDocumento>`,
    `        <Nombre>${esc(traveller.firstName)}</Nombre>`,
    `        <Apellidos>${esc(traveller.lastName)}</Apellidos>`,
    `        <Nacionalidad>${esc(traveller.nationality)}</Nacionalidad>`,
    `        <FechaNacimiento>${esc(traveller.birthdate)}</FechaNacimiento>`,
    `        <Reserva>${esc(traveller.reservationCode)}</Reserva>`,
    '      </Viajero>',
    '    </Viajeros>',
    '  </Solicitud>',
    '</SCES_XML>'
  ].join('\n');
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
        headers: { 'content-type': 'application/xml; charset=utf-8', 'content-length': Buffer.byteLength(xml) },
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

function mtlsAgent(certPath?: string, keyPath?: string): https.Agent | undefined {
  if (!certPath || !keyPath) return undefined;
  return new https.Agent({
    cert: fs.readFileSync(certPath),
    key: fs.readFileSync(keyPath),
    rejectUnauthorized: true
  });
}

export async function submitSes(xml: string): Promise<{ mode: 'real' | 'mock'; receipt: string }> {
  const endpoint = process.env.SES_HOSPEDAJES_ENDPOINT;
  if (!endpoint) {
    return { mode: 'mock', receipt: `MOCK-SES-${randomUUID().toUpperCase()}` };
  }
  const agent = mtlsAgent(process.env.SES_HOSPEDAJES_CERT_PATH, process.env.SES_HOSPEDAJES_CERT_KEY_PATH);
  const res = await postXml(endpoint, xml, agent);
  if (res.status < 200 || res.status >= 300) throw new Error(`ses ${res.status}: ${res.body.slice(0, 300)}`);
  const match = res.body.match(/<NumeroComunicacion>([^<]+)<\/NumeroComunicacion>/);
  return { mode: 'real', receipt: match?.[1] ?? `SES-${randomUUID()}` };
}
