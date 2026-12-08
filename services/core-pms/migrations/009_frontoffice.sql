CREATE TABLE IF NOT EXISTS rate_calendar (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  room_type_id UUID NOT NULL,
  date DATE NOT NULL,
  price_cents INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (room_type_id, date)
);

CREATE TABLE IF NOT EXISTS guest_requests (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  reservation_id UUID NOT NULL,
  type TEXT NOT NULL,
  note TEXT,
  sla_minutes INT NOT NULL DEFAULT 60,
  status TEXT NOT NULL DEFAULT 'open',
  due_at TIMESTAMPTZ,
  done_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_guest_requests_hotel
  ON guest_requests (hotel_id, status);

CREATE TABLE IF NOT EXISTS lost_and_found (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  item TEXT NOT NULL,
  found_location TEXT,
  found_date DATE NOT NULL,
  room_number TEXT,
  guest_email TEXT,
  status TEXT NOT NULL DEFAULT 'stored',
  retention_until DATE,
  returned_to TEXT,
  returned_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cash_closes (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  z_number INT NOT NULL,
  close_date DATE NOT NULL,
  totals JSONB NOT NULL,
  counted_cash_cents INT,
  variance_cents INT,
  closed_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, close_date)
);

ALTER TABLE master_folio_charges ADD COLUMN IF NOT EXISTS method TEXT;
