CREATE TABLE IF NOT EXISTS scheduled_reports (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  report_type TEXT NOT NULL DEFAULT 'night_audit',
  hour INT NOT NULL DEFAULT 3,
  to_email TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  last_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
