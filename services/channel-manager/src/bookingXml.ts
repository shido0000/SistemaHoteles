export interface AvailabilityDay {
  date: string;
  roomTypeId: string;
  available: number;
  priceCents: number | null;
  minStay?: number;
  closed?: boolean;
}

function esc(value: unknown): string {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function buildBookingXml(hotelCode: string, roomTypeCode: string, days: AvailabilityDay[]): string {
  const avas = days
    .map(
      (d) =>
        [
          '        <AVA>',
          `          <DATE>${esc(d.date)}</DATE>`,
          `          <NUMROOMS>${esc(d.available)}</NUMROOMS>`,
          d.priceCents !== null ? `          <PRICE>${esc(d.priceCents)}</PRICE>` : null,
          d.minStay !== undefined ? `          <MINSTAY>${esc(d.minStay)}</MINSTAY>` : null,
          `          <CLOSED>${esc(d.closed ? 1 : 0)}</CLOSED>`,
          '        </AVA>'
        ]
          .filter(Boolean)
          .join('\n')
    )
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<AVAILABILITY>',
    `  <HOTEL CODE="${esc(hotelCode)}"/>`,
    '    <AVASTAY>',
    `      <ROOMSTAY CODE="${esc(roomTypeCode)}">`,
    avas,
    '      </ROOMSTAY>',
    '    </AVASTAY>',
    '</AVAILABILITY>'
  ].join('\n');
}

export interface ParsedAva {
  date: string;
  available: number;
  priceCents: number | null;
  closed: boolean;
}

export function parseBookingXmlAvailability(xml: string): ParsedAva[] {
  const out: ParsedAva[] = [];
  const avaRe = /<AVA>([\s\S]*?)<\/AVA>/g;
  let match: RegExpExecArray | null;
  while ((match = avaRe.exec(xml)) !== null) {
    const block = match[1];
    const pick = (tag: string) => block.match(new RegExp(`<${tag}>([^<]+)</${tag}>`))?.[1] ?? null;
    const date = pick('DATE');
    if (!date) continue;
    out.push({
      date,
      available: Number(pick('NUMROOMS') ?? 0),
      priceCents: pick('PRICE') !== null ? Number(pick('PRICE')) : null,
      closed: pick('CLOSED') === '1'
    });
  }
  return out;
}
