export interface CsvGuest {
  email: string | null;
  firstName: string;
  lastName: string;
  phone: string | null;
  language: string;
}

export interface CsvReservation {
  guestEmail: string;
  guestFirstName: string;
  guestLastName: string;
  roomTypeCode: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  channel: string;
  totalCents: number | null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',' || char === ';') {
      cells.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parseCsv(text: string): string[][] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.map(parseCsvLine);
}

export function parseGuestsCsv(text: string): { rows: CsvGuest[]; errors: string[] } {
  const rows: CsvGuest[] = [];
  const errors: string[] = [];
  const all = parseCsv(text);
  if (all.length === 0) return { rows, errors };
  const header = all[0].map((cell) => cell.toLowerCase());
  const idx = {
    email: header.indexOf('email'),
    firstName: header.indexOf('first_name'),
    lastName: header.indexOf('last_name'),
    phone: header.indexOf('phone'),
    language: header.indexOf('language')
  };
  if (idx.firstName === -1 || idx.lastName === -1) {
    throw new Error('CSV header must include at least first_name and last_name');
  }
  for (let i = 1; i < all.length; i += 1) {
    const cells = all[i];
    const email = idx.email !== -1 && cells[idx.email] ? cells[idx.email] : null;
    const firstName = cells[idx.firstName] ?? '';
    const lastName = cells[idx.lastName] ?? '';
    if (!firstName || !lastName) {
      errors.push(`row ${i + 1}: missing first_name or last_name`);
      continue;
    }
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      errors.push(`row ${i + 1}: invalid email ${email}`);
      continue;
    }
    rows.push({
      email,
      firstName,
      lastName,
      phone: idx.phone !== -1 && cells[idx.phone] ? cells[idx.phone] : null,
      language: idx.language !== -1 && cells[idx.language] ? cells[idx.language] : 'es'
    });
  }
  return { rows, errors };
}

const CHANNELS = new Set(['direct', 'booking_com', 'expedia', 'airbnb', 'gds', 'corporate', 'walk_in']);

export function parseReservationsCsv(text: string): { rows: CsvReservation[]; errors: string[] } {
  const rows: CsvReservation[] = [];
  const errors: string[] = [];
  const all = parseCsv(text);
  if (all.length === 0) return { rows, errors };
  const header = all[0].map((cell) => cell.toLowerCase());
  const idx = {
    guestEmail: header.indexOf('guest_email'),
    guestFirstName: header.indexOf('guest_first_name'),
    guestLastName: header.indexOf('guest_last_name'),
    roomTypeCode: header.indexOf('room_type_code'),
    checkIn: header.indexOf('check_in'),
    checkOut: header.indexOf('check_out'),
    adults: header.indexOf('adults'),
    children: header.indexOf('children'),
    channel: header.indexOf('channel'),
    totalCents: header.indexOf('total_cents')
  };
  if (idx.guestEmail === -1 || idx.roomTypeCode === -1 || idx.checkIn === -1 || idx.checkOut === -1) {
    throw new Error('CSV header must include guest_email, room_type_code, check_in and check_out');
  }
  for (let i = 1; i < all.length; i += 1) {
    const cells = all[i];
    const guestEmail = cells[idx.guestEmail] ?? '';
    const roomTypeCode = cells[idx.roomTypeCode] ?? '';
    const checkIn = cells[idx.checkIn] ?? '';
    const checkOut = cells[idx.checkOut] ?? '';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(guestEmail)) {
      errors.push(`row ${i + 1}: invalid guest_email ${guestEmail}`);
      continue;
    }
    if (!roomTypeCode) {
      errors.push(`row ${i + 1}: missing room_type_code`);
      continue;
    }
    if (!ISO_DATE.test(checkIn) || !ISO_DATE.test(checkOut) || checkOut <= checkIn) {
      errors.push(`row ${i + 1}: invalid dates ${checkIn}..${checkOut}`);
      continue;
    }
    const channel = idx.channel !== -1 && cells[idx.channel] ? cells[idx.channel] : 'direct';
    if (!CHANNELS.has(channel)) {
      errors.push(`row ${i + 1}: unknown channel ${channel}`);
      continue;
    }
    const totalCents = idx.totalCents !== -1 && cells[idx.totalCents] ? Number(cells[idx.totalCents]) : null;
    rows.push({
      guestEmail,
      guestFirstName: idx.guestFirstName !== -1 && cells[idx.guestFirstName] ? cells[idx.guestFirstName] : guestEmail.split('@')[0],
      guestLastName: idx.guestLastName !== -1 && cells[idx.guestLastName] ? cells[idx.guestLastName] : 'Importado',
      roomTypeCode,
      checkIn,
      checkOut,
      adults: idx.adults !== -1 && cells[idx.adults] ? Number(cells[idx.adults]) || 2 : 2,
      children: idx.children !== -1 && cells[idx.children] ? Number(cells[idx.children]) || 0 : 0,
      channel,
      totalCents: totalCents !== null && Number.isFinite(totalCents) ? Math.round(totalCents) : null
    });
  }
  return { rows, errors };
}
