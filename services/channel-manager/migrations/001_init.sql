CREATE TABLE IF NOT EXISTS channels (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  ota TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS listings (
  id UUID PRIMARY KEY,
  channel_id UUID NOT NULL REFERENCES channels(id),
  hotel_id UUID NOT NULL,
  room_type_id UUID NOT NULL,
  external_code TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS processed_external_codes (
  external_code TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
