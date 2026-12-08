CREATE TABLE IF NOT EXISTS channel_rate_pushes (
  id UUID PRIMARY KEY,
  channel_id UUID NOT NULL REFERENCES channels(id),
  hotel_id UUID NOT NULL,
  room_type_code TEXT NOT NULL,
  stay_date DATE NOT NULL,
  price_cents INT NOT NULL,
  sell_price_cents INT NOT NULL,
  pushed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (channel_id, room_type_code, stay_date)
);

CREATE TABLE IF NOT EXISTS channel_stop_sell (
  id UUID PRIMARY KEY,
  channel_id UUID NOT NULL REFERENCES channels(id),
  room_type_code TEXT NOT NULL DEFAULT '*',
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
