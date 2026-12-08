CREATE TABLE IF NOT EXISTS stock_par_levels (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  ingredient TEXT NOT NULL,
  min_qty NUMERIC(10,3) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, ingredient)
);
