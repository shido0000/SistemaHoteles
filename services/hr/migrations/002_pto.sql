ALTER TABLE employees ADD COLUMN IF NOT EXISTS vacation_days INT NOT NULL DEFAULT 23;

CREATE TABLE IF NOT EXISTS pto_requests (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  employee_id UUID NOT NULL REFERENCES employees(id),
  kind TEXT NOT NULL,
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  days INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pto_requests_employee ON pto_requests (employee_id, status);
