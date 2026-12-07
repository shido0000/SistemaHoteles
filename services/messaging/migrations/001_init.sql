CREATE TABLE IF NOT EXISTS templates (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  code TEXT NOT NULL,
  channel TEXT NOT NULL,
  subject TEXT,
  body TEXT NOT NULL,
  trigger_event TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, code)
);

CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  reservation_code TEXT,
  guest_email TEXT,
  channel TEXT NOT NULL,
  template_code TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',
  trigger_source TEXT NOT NULL DEFAULT 'manual',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
