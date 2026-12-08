ALTER TABLE online_checkins ADD COLUMN IF NOT EXISTS ses_receipt TEXT;
ALTER TABLE online_checkins ADD COLUMN IF NOT EXISTS ses_mode TEXT;
