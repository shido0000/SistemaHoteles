CREATE TABLE IF NOT EXISTS assets (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  location TEXT,
  purchase_date DATE,
  purchase_cost_cents INT,
  warranty_until DATE,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS asset_id UUID REFERENCES assets(id);
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS cost_cents INT;
