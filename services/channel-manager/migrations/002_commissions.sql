ALTER TABLE channels ADD COLUMN IF NOT EXISTS commission_pct NUMERIC(5,2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS channel_bookings (
  id UUID PRIMARY KEY,
  channel_id UUID NOT NULL REFERENCES channels(id),
  hotel_id UUID NOT NULL,
  external_code TEXT NOT NULL UNIQUE,
  pms_code TEXT,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  amount_cents INT NOT NULL DEFAULT 0,
  commission_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
  commission_cents INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
