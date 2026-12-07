CREATE TABLE IF NOT EXISTS sensor_readings (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  sensor_type TEXT NOT NULL,
  zone TEXT,
  value NUMERIC(10,3) NOT NULL,
  unit TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wifi_vouchers (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  code TEXT NOT NULL UNIQUE,
  days INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'available',
  used_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lock_events (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  room_number TEXT NOT NULL,
  action TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
