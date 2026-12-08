CREATE TABLE IF NOT EXISTS pickup_snapshots (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  stay_date DATE NOT NULL,
  rooms_sold INT NOT NULL,
  revenue_cents INT NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pickup_snapshots_hotel_stay ON pickup_snapshots (hotel_id, stay_date, captured_at);
