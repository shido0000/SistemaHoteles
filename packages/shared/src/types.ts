export type ReservationStatus =
  | 'pending'
  | 'confirmed'
  | 'checked_in'
  | 'checked_out'
  | 'cancelled';

export type Channel =
  | 'direct'
  | 'booking_com'
  | 'expedia'
  | 'airbnb'
  | 'gds'
  | 'corporate'
  | 'walk_in';

export interface Hotel {
  id: string;
  name: string;
  currency: string;
  createdAt: string;
}

export interface RoomType {
  id: string;
  hotelId: string;
  code: string;
  name: string;
  maxOccupancy: number;
  totalRooms: number;
}

export interface Room {
  id: string;
  hotelId: string;
  roomTypeId: string;
  number: string;
  floor: number | null;
  status: 'clean' | 'dirty' | 'occupied' | 'out_of_service';
}

export interface RatePlan {
  id: string;
  hotelId: string;
  roomTypeId: string;
  code: string;
  name: string;
  basePriceCents: number;
}

export interface Guest {
  id: string;
  hotelId: string;
  email: string | null;
  firstName: string;
  lastName: string;
  phone: string | null;
  language: string;
}

export interface Reservation {
  id: string;
  hotelId: string;
  code: string;
  guestId: string;
  roomTypeId: string;
  ratePlanId: string | null;
  channel: Channel;
  status: ReservationStatus;
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  totalCents: number;
  currency: string;
  roomId: string | null;
  createdAt: string;
}

export interface ReservationCharge {
  id: string;
  reservationId: string;
  description: string;
  amountCents: number;
  postedAt: string;
}

export interface NightAvailability {
  date: string;
  total: number;
  booked: number;
  available: number;
}

export interface StayQuote {
  nights: number;
  subtotalCents: number;
  currency: string;
}
