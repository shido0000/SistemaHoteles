CREATE TABLE IF NOT EXISTS journal_entries (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  entry_date DATE NOT NULL,
  department TEXT NOT NULL,
  concept TEXT NOT NULL,
  revenue_cents INT NOT NULL DEFAULT 0,
  cost_cents INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  reservation_code TEXT NOT NULL,
  number TEXT NOT NULL UNIQUE,
  issuer_nif TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  base_cents INT NOT NULL,
  iva_cents INT NOT NULL,
  ieet_cents INT NOT NULL DEFAULT 0,
  total_cents INT NOT NULL,
  huella TEXT NOT NULL,
  prev_huella TEXT
);
