ALTER TABLE payment_intents ADD COLUMN IF NOT EXISTS provider_ref TEXT;

ALTER TABLE payment_intents ADD COLUMN IF NOT EXISTS threeds TEXT NOT NULL DEFAULT 'not_required';
