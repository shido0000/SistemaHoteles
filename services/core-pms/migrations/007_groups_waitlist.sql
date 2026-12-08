CREATE TABLE IF NOT EXISTS group_blocks (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id),
  name TEXT NOT NULL,
  room_type_id UUID NOT NULL REFERENCES room_types(id),
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  rooms_blocked INT NOT NULL,
  cutoff_date DATE,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE reservations ADD COLUMN IF NOT EXISTS group_block_id UUID REFERENCES group_blocks(id);

CREATE TABLE IF NOT EXISTS waitlist (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id),
  room_type_id UUID REFERENCES room_types(id),
  guest_email TEXT NOT NULL,
  guest_name TEXT NOT NULL,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  converted_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
