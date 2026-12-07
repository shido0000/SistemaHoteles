CREATE TABLE IF NOT EXISTS online_checkins (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  reservation_code TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  doc_type TEXT,
  doc_number TEXT,
  doc_first_name TEXT,
  doc_last_name TEXT,
  doc_nationality TEXT,
  doc_birthdate DATE,
  ses_payload JSONB,
  ses_status TEXT,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mobile_keys (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  reservation_code TEXT NOT NULL,
  pin TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
