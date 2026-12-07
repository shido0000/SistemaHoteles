import type { Channel, ReservationStatus } from './types';

export interface ReservationEventData {
  reservationId: string;
  code: string;
  hotelId: string;
  guestId: string;
  roomTypeId: string;
  channel: Channel;
  status: ReservationStatus;
  checkIn: string;
  checkOut: string;
  totalCents: number;
}

export type DomainEvent =
  | { type: 'reservation.created'; occurredAt: string; payload: ReservationEventData }
  | { type: 'reservation.modified'; occurredAt: string; payload: ReservationEventData }
  | { type: 'reservation.cancelled'; occurredAt: string; payload: ReservationEventData }
  | { type: 'reservation.checked_in'; occurredAt: string; payload: ReservationEventData & { roomId: string } }
  | { type: 'reservation.checked_out'; occurredAt: string; payload: ReservationEventData & { roomId: string } }
  | { type: 'charge.posted'; occurredAt: string; payload: { reservationId: string; amountCents: number; description: string } };

export const EVENT_TYPES: DomainEvent['type'][] = [
  'reservation.created',
  'reservation.modified',
  'reservation.cancelled',
  'reservation.checked_in',
  'reservation.checked_out',
  'charge.posted'
];

export interface OutboxEvent {
  id: number;
  type: DomainEvent['type'];
  payload: unknown;
  occurredAt: string;
}

export interface EventBus {
  publish(event: DomainEvent): void | Promise<void>;
}
