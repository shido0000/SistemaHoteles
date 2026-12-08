CREATE TABLE IF NOT EXISTS deposits (
  id UUID PRIMARY KEY,
  reservation_code TEXT NOT NULL,
  hotel_id UUID NOT NULL,
  amount_cents INT NOT NULL,
  applied_cents INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'captured',
  intent_id UUID NOT NULL REFERENCES payment_intents(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_deposits_reservation
  ON deposits (reservation_code);
