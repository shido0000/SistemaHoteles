CREATE TABLE IF NOT EXISTS reservation_transfers (
  id UUID PRIMARY KEY,
  reservation_id UUID NOT NULL REFERENCES reservations(id),
  new_reservation_id UUID NOT NULL REFERENCES reservations(id),
  from_hotel_id UUID NOT NULL REFERENCES hotels(id),
  to_hotel_id UUID NOT NULL REFERENCES hotels(id),
  from_guest_id UUID NOT NULL REFERENCES guests(id),
  to_guest_id UUID NOT NULL REFERENCES guests(id),
  reason TEXT,
  rgpd_basis TEXT NOT NULL,
  consent_text TEXT,
  requested_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
