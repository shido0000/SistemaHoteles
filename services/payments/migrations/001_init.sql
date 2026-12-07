CREATE TABLE IF NOT EXISTS payment_intents (
  id UUID PRIMARY KEY,
  reservation_code TEXT NOT NULL,
  hotel_id UUID NOT NULL,
  amount_cents INT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'EUR',
  status TEXT NOT NULL DEFAULT 'requires_payment',
  provider TEXT NOT NULL DEFAULT 'mock_psp',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payment_transactions (
  id UUID PRIMARY KEY,
  intent_id UUID NOT NULL REFERENCES payment_intents(id),
  type TEXT NOT NULL,
  amount_cents INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ota_remittances (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  channel TEXT NOT NULL,
  period_from DATE NOT NULL,
  period_to DATE NOT NULL,
  gross_cents INT NOT NULL,
  commission_cents INT NOT NULL,
  net_cents INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
