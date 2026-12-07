import { randomUUID } from 'node:crypto';

export interface IncomingHeaders {
  'x-request-id'?: string | string[] | undefined;
  traceparent?: string | string[] | undefined;
  [key: string]: string | string[] | undefined;
}

const TRACEPARENT_RE = /^[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function requestIdFromHeaders(headers: IncomingHeaders): string | undefined {
  const explicit = first(headers['x-request-id']);
  if (explicit) return explicit;
  const tp = first(headers.traceparent);
  if (tp) {
    const match = TRACEPARENT_RE.exec(tp);
    if (match) return match[2];
  }
  return undefined;
}

export function traceparentFor(requestId: string): string {
  return `00-${randomUUID().replace(/-/g, '')}-${requestId.replace(/-/g, '').padEnd(16, '0').slice(0, 16)}-01`;
}
