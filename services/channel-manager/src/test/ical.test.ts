import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildIcs, parseIcs } from '../ical';
import { buildBookingXml, parseBookingXmlAvailability } from '../bookingXml';

test('ical build/parse roundtrip keeps uid, dates and guest email', () => {
  const ics = buildIcs('Hotel Test', [
    {
      uid: 'SH-RES-1@sistemahoteles',
      summary: 'RES-1',
      checkIn: '2026-03-01',
      checkOut: '2026-03-04',
      createdAt: '2026-02-01T10:00:00Z',
      guestName: 'Ana Lopez',
      guestEmail: 'ana@example.com'
    },
    {
      uid: 'SH-RES-2@sistemahoteles',
      summary: 'RES-2',
      checkIn: '2026-03-05',
      checkOut: '2026-03-07'
    }
  ]);
  assert.match(ics, /BEGIN:VCALENDAR/);
  const events = parseIcs(ics);
  assert.equal(events.length, 2);
  assert.equal(events[0].uid, 'SH-RES-1@sistemahoteles');
  assert.equal(events[0].checkIn, '2026-03-01');
  assert.equal(events[0].checkOut, '2026-03-04');
  assert.equal(events[0].guestEmail, 'ana@example.com');
  assert.equal(events[1].guestEmail, null);
});

test('booking xml contains AVASTAY/AVA fields and parses back', () => {
  const xml = buildBookingXml('HOTEL1', 'DBL', [
    { date: '2026-03-01', roomTypeId: 'rt', available: 3, priceCents: 12000, minStay: 2, closed: false },
    { date: '2026-03-02', roomTypeId: 'rt', available: 0, priceCents: null, closed: true }
  ]);
  assert.match(xml, /<AVAILABILITY>/);
  assert.match(xml, /HOTEL CODE="HOTEL1"/);
  assert.match(xml, /<DATE>2026-03-01<\/DATE>/);
  const parsed = parseBookingXmlAvailability(xml);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].available, 3);
  assert.equal(parsed[0].priceCents, 12000);
  assert.equal(parsed[1].closed, true);
  assert.equal(parsed[1].priceCents, null);
});
