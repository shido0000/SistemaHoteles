ALTER TABLE hotels ADD COLUMN IF NOT EXISTS tax_id TEXT;
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS city TEXT;
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS contact_email TEXT;

CREATE TABLE IF NOT EXISTS reservation_payments (
  id UUID PRIMARY KEY,
  reservation_id UUID NOT NULL REFERENCES reservations(id),
  amount_cents INT NOT NULL,
  method TEXT NOT NULL DEFAULT 'card',
  psp_intent_id TEXT,
  status TEXT NOT NULL DEFAULT 'received',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reservation_payments
  ON reservation_payments (reservation_id);

CREATE TABLE IF NOT EXISTS parties (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  first_name TEXT,
  last_name TEXT,
  phone TEXT,
  language TEXT NOT NULL DEFAULT 'es',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS guest_parties (
  guest_id UUID PRIMARY KEY REFERENCES guests(id),
  party_id UUID NOT NULL REFERENCES parties(id)
);
