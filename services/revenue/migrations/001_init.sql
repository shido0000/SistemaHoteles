CREATE TABLE IF NOT EXISTS compset_rates (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  competitor TEXT NOT NULL,
  room_type_code TEXT NOT NULL,
  stay_date DATE NOT NULL,
  price_cents INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, competitor, room_type_code, stay_date)
);

CREATE TABLE IF NOT EXISTS corporate_accounts (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  name TEXT NOT NULL,
  rate_code TEXT NOT NULL,
  discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, rate_code)
);

CREATE TABLE IF NOT EXISTS blocks (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  name TEXT NOT NULL,
  room_type_id UUID NOT NULL,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  rooms_allotted INT NOT NULL,
  pickup INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS applied_recommendations (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  rate_plan_id UUID NOT NULL,
  base_price_cents INT NOT NULL,
  new_price_cents INT NOT NULL,
  occupancy_pct NUMERIC(5,2) NOT NULL,
  compset_index NUMERIC(6,2),
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
