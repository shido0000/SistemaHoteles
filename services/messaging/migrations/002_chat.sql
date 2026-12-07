CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  reservation_code TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('guest_to_staff', 'staff_to_guest')),
  body TEXT NOT NULL,
  author TEXT,
  read_by_staff BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_reservation
  ON chat_messages (reservation_code, created_at);
