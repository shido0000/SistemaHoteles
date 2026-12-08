export interface IcalReservation {
  uid: string;
  summary: string;
  checkIn: string;
  checkOut: string;
  createdAt?: string;
  guestName?: string;
  guestEmail?: string;
}

function icsDate(date: string): string {
  return date.replace(/-/g, '');
}

function icsTimestamp(iso: string | undefined): string {
  return (iso ? new Date(iso).toISOString() : new Date().toISOString()).replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function escapeIcs(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

export function buildIcs(hotelName: string, reservations: IcalReservation[]): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SistemaHoteles//Channel Manager//ES',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeIcs(hotelName)}`
  ];
  for (const r of reservations) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${escapeIcs(r.uid)}`,
      `DTSTAMP:${icsTimestamp(r.createdAt)}`,
      `DTSTART;VALUE=DATE:${icsDate(r.checkIn)}`,
      `DTEND;VALUE=DATE:${icsDate(r.checkOut)}`,
      `SUMMARY:${escapeIcs(r.guestName ? `${r.guestName} (${r.summary})` : r.summary)}`,
      r.guestEmail ? `DESCRIPTION:${escapeIcs(`guest: ${r.guestEmail}`)}` : `DESCRIPTION:${escapeIcs(r.summary)}`,
      'STATUS:CONFIRMED',
      'END:VEVENT'
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function unfold(text: string): string[] {
  return text
    .replace(/\r\n[ \t]/g, '')
    .replace(/\n[ \t]/g, '')
    .split(/\r?\n/);
}

export interface ParsedIcsEvent {
  uid: string;
  summary: string;
  checkIn: string;
  checkOut: string;
  guestEmail: string | null;
}

export function parseIcs(text: string): ParsedIcsEvent[] {
  const lines = unfold(text);
  const events: ParsedIcsEvent[] = [];
  let current: Record<string, string> | null = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = {};
    } else if (line === 'END:VEVENT') {
      if (current && current.UID) {
        const start = current['DTSTART;VALUE=DATE'] ?? current.DTSTART ?? '';
        const end = current['DTEND;VALUE=DATE'] ?? current.DTEND ?? '';
        const iso = (v: string) => (v.length === 8 ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : v.slice(0, 10));
        const description = current.DESCRIPTION ?? '';
        const email = description.match(/guest:\s*(\S+@\S+)/)?.[1] ?? null;
        events.push({
          uid: current.UID,
          summary: current.SUMMARY ?? '',
          checkIn: iso(start),
          checkOut: iso(end),
          guestEmail: email
        });
      }
      current = null;
    } else if (current) {
      const idx = line.indexOf(':');
      if (idx > 0) {
        const key = line.slice(0, idx);
        current[key] = line.slice(idx + 1);
      }
    }
  }
  return events;
}
