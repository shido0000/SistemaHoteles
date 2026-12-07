CREATE TABLE IF NOT EXISTS dw_fact_reservations (
  reservation_id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  code TEXT NOT NULL,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  nights INT NOT NULL,
  adults INT NOT NULL,
  children INT NOT NULL,
  total_cents INT NOT NULL,
  created_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS dw_fact_charges (
  id UUID PRIMARY KEY,
  reservation_id UUID NOT NULL,
  hotel_id UUID NOT NULL,
  description TEXT NOT NULL,
  amount_cents INT NOT NULL,
  posted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS dw_fact_sensor_readings (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  sensor_type TEXT NOT NULL,
  zone TEXT,
  value NUMERIC(10,3) NOT NULL,
  unit TEXT NOT NULL,
  recorded_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_dw_reservations_hotel ON dw_fact_reservations(hotel_id, check_in);
CREATE INDEX IF NOT EXISTS idx_dw_charges_hotel ON dw_fact_charges(hotel_id, posted_at);
CREATE INDEX IF NOT EXISTS idx_dw_sensors_hotel ON dw_fact_sensor_readings(hotel_id, sensor_type, recorded_at);
