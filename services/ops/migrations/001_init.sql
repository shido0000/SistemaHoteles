CREATE TABLE IF NOT EXISTS attendants (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  name TEXT NOT NULL,
  shift TEXT NOT NULL DEFAULT 'morning',
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tasks (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  room_id UUID,
  room_number TEXT,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  priority TEXT NOT NULL DEFAULT 'normal',
  assignee_id UUID REFERENCES attendants(id),
  notes TEXT,
  source_event TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS work_orders (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  room_id UUID,
  area TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS preventive_plans (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  asset TEXT NOT NULL,
  title TEXT NOT NULL,
  every_days INT NOT NULL,
  last_done_at DATE,
  next_due_at DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
