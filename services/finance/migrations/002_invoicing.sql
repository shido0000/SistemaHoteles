CREATE TABLE IF NOT EXISTS invoice_series (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  code TEXT NOT NULL,
  next_number INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, code)
);

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS series TEXT NOT NULL DEFAULT 'F';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS number_seq INT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'invoice';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'issued';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rectifies_invoice_id UUID REFERENCES invoices(id);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS nights INT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS guests INT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS exempt_guests INT NOT NULL DEFAULT 0;

ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_number_key;
ALTER TABLE invoices ADD CONSTRAINT invoices_number_hotel_key UNIQUE (hotel_id, number);

CREATE INDEX IF NOT EXISTS idx_invoices_hotel
  ON invoices (hotel_id, issued_at DESC);
