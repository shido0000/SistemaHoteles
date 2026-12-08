CREATE TABLE IF NOT EXISTS corporate_accounts (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  name TEXT NOT NULL,
  tax_id TEXT,
  rate_code TEXT,
  discount_pct INT NOT NULL DEFAULT 0,
  credit_limit_cents INT,
  payment_terms_days INT NOT NULL DEFAULT 30,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE corporate_accounts ADD COLUMN IF NOT EXISTS tax_id TEXT;
ALTER TABLE corporate_accounts ADD COLUMN IF NOT EXISTS credit_limit_cents INT;
ALTER TABLE corporate_accounts ADD COLUMN IF NOT EXISTS payment_terms_days INT NOT NULL DEFAULT 30;
ALTER TABLE corporate_accounts ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';

ALTER TABLE reservations ADD COLUMN IF NOT EXISTS corporate_account_id UUID REFERENCES corporate_accounts(id);
ALTER TABLE group_blocks ADD COLUMN IF NOT EXISTS corporate_account_id UUID REFERENCES corporate_accounts(id);

CREATE TABLE IF NOT EXISTS master_folio_charges (
  id UUID PRIMARY KEY,
  block_id UUID NOT NULL REFERENCES group_blocks(id),
  reservation_id UUID REFERENCES reservations(id),
  description TEXT NOT NULL,
  amount_cents INT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'charge',
  posted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_master_folio_block
  ON master_folio_charges (block_id, kind);
