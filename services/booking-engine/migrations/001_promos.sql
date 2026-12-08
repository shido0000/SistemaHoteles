CREATE TABLE IF NOT EXISTS promocodes (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  code TEXT NOT NULL,
  pct_off INT,
  cents_off INT,
  valid_from DATE,
  valid_to DATE,
  max_redemptions INT,
  redemptions INT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, code)
);

CREATE TABLE IF NOT EXISTS vouchers (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  code TEXT NOT NULL UNIQUE,
  amount_cents INT NOT NULL,
  balance_cents INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
