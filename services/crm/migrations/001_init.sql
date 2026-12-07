CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  pms_guest_id UUID NOT NULL,
  email TEXT,
  first_name TEXT,
  last_name TEXT,
  language TEXT,
  vip BOOLEAN NOT NULL DEFAULT false,
  preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  stays INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, pms_guest_id)
);

CREATE TABLE IF NOT EXISTS segments (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  UNIQUE (hotel_id, name)
);

CREATE TABLE IF NOT EXISTS segment_members (
  segment_id UUID NOT NULL REFERENCES segments(id),
  profile_id UUID NOT NULL REFERENCES profiles(id),
  PRIMARY KEY (segment_id, profile_id)
);

CREATE TABLE IF NOT EXISTS reviews (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  profile_id UUID REFERENCES profiles(id),
  source TEXT NOT NULL,
  rating INT NOT NULL,
  comment TEXT,
  response_text TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS upsell_offers (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  reservation_code TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  price_cents INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'offered',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS loyalty_accounts (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  profile_id UUID NOT NULL REFERENCES profiles(id),
  points INT NOT NULL DEFAULT 0,
  UNIQUE (profile_id)
);

CREATE TABLE IF NOT EXISTS loyalty_ledger (
  id UUID PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES loyalty_accounts(id),
  delta INT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
