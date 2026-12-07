CREATE TABLE IF NOT EXISTS consents (
  id UUID PRIMARY KEY,
  profile_id UUID NOT NULL REFERENCES profiles(id),
  consent_type TEXT NOT NULL,
  granted BOOLEAN NOT NULL,
  source TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (profile_id, consent_type)
);

CREATE INDEX IF NOT EXISTS idx_consents_profile ON consents(profile_id);

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS anonymized_at TIMESTAMPTZ;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
