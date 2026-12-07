CREATE TABLE IF NOT EXISTS outlets (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'restaurant',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS menu_items (
  id UUID PRIMARY KEY,
  outlet_id UUID NOT NULL REFERENCES outlets(id),
  name TEXT NOT NULL,
  price_cents INT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  outlet_id UUID NOT NULL REFERENCES outlets(id),
  reservation_code TEXT,
  table_label TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  total_cents INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS order_lines (
  id UUID PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES orders(id),
  menu_item_id UUID NOT NULL,
  name TEXT NOT NULL,
  qty INT NOT NULL,
  price_cents INT NOT NULL
);

CREATE TABLE IF NOT EXISTS recipes (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  name TEXT NOT NULL,
  output_portions INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS recipe_ingredients (
  id UUID PRIMARY KEY,
  recipe_id UUID NOT NULL REFERENCES recipes(id),
  ingredient TEXT NOT NULL,
  qty NUMERIC(10,3) NOT NULL,
  unit TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  ingredient TEXT NOT NULL,
  qty NUMERIC(10,3) NOT NULL,
  unit TEXT NOT NULL,
  type TEXT NOT NULL,
  unit_cost_cents INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
