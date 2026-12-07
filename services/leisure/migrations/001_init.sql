CREATE TABLE IF NOT EXISTS spa_services (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  name TEXT NOT NULL,
  duration_min INT NOT NULL,
  price_cents INT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS spa_appointments (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  service_id UUID NOT NULL REFERENCES spa_services(id),
  reservation_code TEXT,
  guest_name TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS function_spaces (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  name TEXT NOT NULL,
  capacity INT NOT NULL,
  daily_rate_cents INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS event_leads (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  company TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  contact_email TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS event_bookings (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  lead_id UUID NOT NULL REFERENCES event_leads(id),
  space_id UUID NOT NULL REFERENCES function_spaces(id),
  event_date DATE NOT NULL,
  pax INT NOT NULL,
  menu_cents_per_pax INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'option',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
