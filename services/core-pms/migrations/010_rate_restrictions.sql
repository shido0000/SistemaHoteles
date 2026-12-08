CREATE TABLE IF NOT EXISTS rate_restrictions (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id),
  room_type_id UUID REFERENCES room_types(id),
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  min_stay INT,
  closed_to_arrival BOOLEAN NOT NULL DEFAULT false,
  closed_to_departure BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rate_restrictions_hotel_dates ON rate_restrictions (hotel_id, from_date, to_date);
