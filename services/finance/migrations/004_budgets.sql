CREATE TABLE IF NOT EXISTS budgets (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  year INT NOT NULL,
  month INT NOT NULL,
  department TEXT NOT NULL,
  revenue_cents INT NOT NULL DEFAULT 0,
  cost_cents INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, year, month, department)
);
