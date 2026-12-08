CREATE TABLE IF NOT EXISTS upsell_items (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  price_cents INT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, code)
);

CREATE TABLE IF NOT EXISTS upsell_orders (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  reservation_code TEXT NOT NULL,
  upsell_id UUID NOT NULL REFERENCES upsell_items(id),
  status TEXT NOT NULL DEFAULT 'ordered',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
