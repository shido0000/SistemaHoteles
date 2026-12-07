ALTER TABLE delivery_log ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0;
ALTER TABLE delivery_log ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_delivery_log_retry ON delivery_log(status, next_retry_at);
ALTER TABLE delivery_log ADD COLUMN IF NOT EXISTS payload JSONB;
ALTER TABLE delivery_log ADD COLUMN IF NOT EXISTS occurred_at TIMESTAMPTZ;
