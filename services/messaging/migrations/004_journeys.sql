CREATE TABLE IF NOT EXISTS journeys (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  trigger_type TEXT NOT NULL,
  template_code TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, trigger_type)
);

CREATE TABLE IF NOT EXISTS journey_runs (
  id UUID PRIMARY KEY,
  journey_id UUID NOT NULL REFERENCES journeys(id),
  reservation_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (journey_id, reservation_code)
);
