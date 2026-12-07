CREATE TABLE IF NOT EXISTS hotels (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'EUR',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS room_types (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  max_occupancy INT NOT NULL,
  total_rooms INT NOT NULL,
  UNIQUE (hotel_id, code)
);

CREATE TABLE IF NOT EXISTS rooms (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id),
  room_type_id UUID NOT NULL REFERENCES room_types(id),
  number TEXT NOT NULL,
  floor INT,
  status TEXT NOT NULL DEFAULT 'clean',
  UNIQUE (hotel_id, number)
);

CREATE TABLE IF NOT EXISTS rate_plans (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id),
  room_type_id UUID NOT NULL REFERENCES room_types(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  base_price_cents INT NOT NULL,
  UNIQUE (hotel_id, code)
);

CREATE TABLE IF NOT EXISTS guests (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id),
  email TEXT,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  phone TEXT,
  language TEXT NOT NULL DEFAULT 'es',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reservations (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id),
  code TEXT NOT NULL UNIQUE,
  guest_id UUID NOT NULL REFERENCES guests(id),
  room_type_id UUID NOT NULL REFERENCES room_types(id),
  rate_plan_id UUID REFERENCES rate_plans(id),
  channel TEXT NOT NULL DEFAULT 'direct',
  status TEXT NOT NULL DEFAULT 'confirmed',
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  adults INT NOT NULL DEFAULT 2,
  children INT NOT NULL DEFAULT 0,
  total_cents INT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'EUR',
  room_id UUID REFERENCES rooms(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reservations_stay
  ON reservations (hotel_id, room_type_id, check_in, check_out);

CREATE TABLE IF NOT EXISTS reservation_charges (
  id UUID PRIMARY KEY,
  reservation_id UUID NOT NULL REFERENCES reservations(id),
  description TEXT NOT NULL,
  amount_cents INT NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
  id BIGSERIAL PRIMARY KEY,
  type TEXT NOT NULL,
  payload JSONB NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
