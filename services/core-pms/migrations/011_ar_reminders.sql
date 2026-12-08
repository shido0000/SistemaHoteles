CREATE TABLE IF NOT EXISTS ar_reminders (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id),
  account_id UUID NOT NULL REFERENCES corporate_accounts(id),
  level INT NOT NULL,
  overdue_cents BIGINT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ar_reminders_account ON ar_reminders (hotel_id, account_id, status);
