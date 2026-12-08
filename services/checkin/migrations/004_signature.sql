ALTER TABLE online_checkins ADD COLUMN IF NOT EXISTS signature_data TEXT;
ALTER TABLE online_checkins ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ;
