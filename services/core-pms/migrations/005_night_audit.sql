CREATE TABLE IF NOT EXISTS night_audits (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id),
  business_date DATE NOT NULL,
  rooms_sold INT NOT NULL DEFAULT 0,
  total_rooms INT NOT NULL DEFAULT 0,
  occupancy_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
  adr_cents INT NOT NULL DEFAULT 0,
  revpar_cents INT NOT NULL DEFAULT 0,
  arrivals INT NOT NULL DEFAULT 0,
  departures INT NOT NULL DEFAULT 0,
  no_shows INT NOT NULL DEFAULT 0,
  no_show_fee_cents INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, business_date)
);
