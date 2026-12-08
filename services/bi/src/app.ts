import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { adrCents, occupancyPct, revparCents, nightsBetween } from '@sistema/shared';
import { cachedJson, type Cache } from '@sistema/service-kit';
import { NotFoundError, PmsClient, ValidationError } from '@sistema/service-kit';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

interface ReservationLite {
  roomTypeId: string;
  status: string;
  checkIn: string;
  checkOut: string;
  totalCents: number;
  adults: number;
  children: number;
  channel: string;
}

const BLOCKING = new Set(['pending', 'confirmed', 'checked_in', 'checked_out']);

export async function registerRoutes(app: FastifyInstance, pms: PmsClient, cache: Cache, revenue?: PmsClient): Promise<void> {
  async function collectChainMetrics(from: string, to: string) {
    const nights = nightsBetween(from, to);
    const hotels = await pms.request<Array<{ id: string; name: string; city?: string | null }>>('GET', '/hotels');
    const perHotel: Array<{
      hotelId: string;
      hotelName: string;
      occupancyPct: number | null;
      adrCents: number | null;
      revparCents: number | null;
      roomsSold: number;
      roomsAvailable: number;
      roomRevenueCents: number;
    }> = [];
    let roomsAvailable = 0;
    let roomsSold = 0;
    let roomRevenueCents = 0;
    let guestsNights = 0;
    for (const hotel of hotels) {
      const [roomTypes, reservations] = await cachedJson(
        cache,
        `chain:${hotel.id}:${from}:${to}`,
        60,
        async () =>
          await Promise.all([
            pms.request<Array<Record<string, unknown>>>('GET', `/hotels/${hotel.id}/room-types`),
            pms.request<Array<ReservationLite>>('GET', `/hotels/${hotel.id}/reservations?from=${from}&to=${to}`)
          ])
      );
      const hotelRoomsAvailable = roomTypes.reduce((acc, rt) => acc + Number(rt.total_rooms) * nights.length, 0);
      let hotelRoomsSold = 0;
      let hotelRevenueCents = 0;
      for (const res of reservations) {
        if (!BLOCKING.has(res.status)) continue;
        const stayNights = nightsBetween(res.checkIn, res.checkOut);
        const overlap = stayNights.filter((n) => n >= from && n < to);
        for (const night of overlap) {
          hotelRoomsSold += 1;
          hotelRevenueCents += Math.round(res.totalCents / stayNights.length);
        }
      }
      for (const res of reservations) {
        if (BLOCKING.has(res.status)) {
          const stayNights = nightsBetween(res.checkIn, res.checkOut);
          guestsNights += (res.adults + res.children) * stayNights.filter((n) => n >= from && n < to).length;
        }
      }
      roomsAvailable += hotelRoomsAvailable;
      roomsSold += hotelRoomsSold;
      roomRevenueCents += hotelRevenueCents;
      perHotel.push({
        hotelId: hotel.id,
        hotelName: hotel.name,
        occupancyPct: occupancyPct(hotelRoomsSold, hotelRoomsAvailable),
        adrCents: adrCents(hotelRevenueCents, hotelRoomsSold),
        revparCents: revparCents(hotelRevenueCents, hotelRoomsAvailable),
        roomsSold: hotelRoomsSold,
        roomsAvailable: hotelRoomsAvailable,
        roomRevenueCents: hotelRevenueCents
      });
    }
    return {
      hotels,
      perHotel,
      totals: {
        occupancyPct: occupancyPct(roomsSold, roomsAvailable),
        adrCents: adrCents(roomRevenueCents, roomsSold),
        revparCents: revparCents(roomRevenueCents, roomsAvailable),
        roomsSold,
        roomsAvailable,
        roomRevenueCents,
        guestsNights
      }
    };
  }

  app.get<{ Querystring: unknown }>('/chain/kpis', async (request) => {
    const query = z.object({ from: isoDate, to: isoDate }).parse(request.query);
    if (query.to <= query.from) throw ValidationError('to must be after from');
    const metrics = await collectChainMetrics(query.from, query.to);
    return {
      from: query.from,
      to: query.to,
      hotelCount: metrics.hotels.length,
      totals: metrics.totals,
      perHotel: metrics.perHotel.sort((a, b) => b.roomRevenueCents - a.roomRevenueCents)
    };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/chain/position/:hotelId', async (request) => {
    const query = z.object({ from: isoDate, to: isoDate }).parse(request.query);
    if (query.to <= query.from) throw ValidationError('to must be after from');
    const metrics = await collectChainMetrics(query.from, query.to);
    const hotel = metrics.perHotel.find((h) => h.hotelId === request.params.hotelId);
    if (!hotel) throw NotFoundError(`hotel ${request.params.hotelId} not found in chain metrics`);
    const ranked = [...metrics.perHotel].sort((a, b) => (b.revparCents ?? 0) - (a.revparCents ?? 0));
    const rank = ranked.findIndex((h) => h.hotelId === request.params.hotelId) + 1;
    const chainRevpar = metrics.totals.revparCents;
    return {
      hotelId: request.params.hotelId,
      from: query.from,
      to: query.to,
      hotel: {
        occupancyPct: hotel.occupancyPct,
        adrCents: hotel.adrCents,
        revparCents: hotel.revparCents,
        roomsSold: hotel.roomsSold,
        roomsAvailable: hotel.roomsAvailable
      },
      chain: {
        hotelCount: metrics.hotels.length,
        occupancyPct: metrics.totals.occupancyPct,
        adrCents: metrics.totals.adrCents,
        revparCents: chainRevpar
      },
      rank,
      revparIndexPct: chainRevpar && chainRevpar > 0 ? Math.round(((hotel.revparCents ?? 0) / chainRevpar) * 1000) / 10 : null,
      ranking: ranked.map((h) => ({
        hotelId: h.hotelId,
        hotelName: h.hotelName,
        occupancyPct: h.occupancyPct,
        adrCents: h.adrCents,
        revparCents: h.revparCents
      }))
    };
  });
  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/kpis', async (request) => {
    const query = z.object({ from: isoDate, to: isoDate }).parse(request.query);
    if (query.to <= query.from) throw ValidationError('to must be after from');
    const nights = nightsBetween(query.from, query.to);
    const [roomTypes, reservations] = await cachedJson(
      cache,
      `kpis:${request.params.hotelId}:${query.from}:${query.to}`,
      60,
      async () =>
        await Promise.all([
          pms.request<Array<Record<string, unknown>>>('GET', `/hotels/${request.params.hotelId}/room-types`),
          pms.request<Array<ReservationLite>>('GET', `/hotels/${request.params.hotelId}/reservations?from=${query.from}&to=${query.to}`)
        ])
    );
    const roomsAvailable = roomTypes.reduce((acc, rt) => acc + Number(rt.total_rooms) * nights.length, 0);
    let roomsSold = 0;
    let roomRevenueCents = 0;
    const byNight = new Map<string, { sold: number; revenueCents: number }>();
    const byChannel = new Map<string, { reservations: number; revenueCents: number }>();
    let guestsNights = 0;
    for (const res of reservations) {
      if (!BLOCKING.has(res.status)) continue;
      const stayNights = nightsBetween(res.checkIn, res.checkOut);
      const overlap = stayNights.filter((n) => n >= query.from && n < query.to);
      for (const night of overlap) {
        const nightly = Math.round(res.totalCents / stayNights.length);
        roomsSold += 1;
        roomRevenueCents += nightly;
        guestsNights += res.adults + res.children;
        const entry = byNight.get(night) ?? { sold: 0, revenueCents: 0 };
        entry.sold += 1;
        entry.revenueCents += nightly;
        byNight.set(night, entry);
      }
      const channel = byChannel.get(res.channel) ?? { reservations: 0, revenueCents: 0 };
      channel.reservations += 1;
      channel.revenueCents += res.totalCents;
      byChannel.set(res.channel, channel);
    }
    return {
      hotelId: request.params.hotelId,
      from: query.from,
      to: query.to,
      occupancyPct: occupancyPct(roomsSold, roomsAvailable),
      adrCents: adrCents(roomRevenueCents, roomsSold),
      revparCents: revparCents(roomRevenueCents, roomsAvailable),
      roomsSold,
      roomsAvailable,
      roomRevenueCents,
      guestsNights,
      byNight: Array.from(byNight.entries()).map(([date, v]) => ({ date, ...v })),
      byChannel: Array.from(byChannel.entries()).map(([channel, v]) => ({ channel, ...v }))
    };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/pickup', async (request) => {
    const query = z.object({ from: isoDate, to: isoDate }).parse(request.query);
    if (query.to <= query.from) throw ValidationError('to must be after from');
    const reservations = await cachedJson(
      cache,
      `pickup:${request.params.hotelId}:${query.from}:${query.to}`,
      60,
      async () =>
        await pms.request<Array<Record<string, unknown>>>('GET', `/hotels/${request.params.hotelId}/reservations?from=${query.from}&to=${query.to}`)
    );
    const byDay = new Map<string, { bookings: number; roomNights: number; revenueCents: number }>();
    for (const res of reservations as Array<{ createdAt?: string; status?: string; checkIn?: string; checkOut?: string; totalCents?: number }>) {
      if (!res.createdAt || !BLOCKING.has(String(res.status))) continue;
      const day = String(res.createdAt).slice(0, 10);
      const roomNights = res.checkIn && res.checkOut ? nightsBetween(res.checkIn, res.checkOut).length : 0;
      const entry = byDay.get(day) ?? { bookings: 0, roomNights: 0, revenueCents: 0 };
      entry.bookings += 1;
      entry.roomNights += roomNights;
      entry.revenueCents += Number(res.totalCents ?? 0);
      byDay.set(day, entry);
    }
    return {
      hotelId: request.params.hotelId,
      from: query.from,
      to: query.to,
      series: Array.from(byDay.entries())
        .map(([date, v]) => ({ date, ...v }))
        .sort((a, b) => (a.date < b.date ? -1 : 1))
    };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/compset', async (request) => {
    const query = z.object({ from: isoDate, to: isoDate }).parse(request.query);
    if (query.to <= query.from) throw ValidationError('to must be after from');
    if (!revenue) return { hotelId: request.params.hotelId, from: query.from, to: query.to, curve: [], competitors: [], marketIndex: null };
    return await cachedJson(
      cache,
      `compset:${request.params.hotelId}:${query.from}:${query.to}`,
      60,
      async () =>
        await revenue.request<Record<string, unknown>>('GET', `/compset/${request.params.hotelId}/curve?from=${query.from}&to=${query.to}`)
    );
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/ine-export', async (request, reply) => {
    const query = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }).parse(request.query);
    const [year, month] = query.month.split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const from = `${query.month}-01`;
    const to = `${query.month}-${String(daysInMonth).padStart(2, '0')}`;
    const [roomTypes, reservations] = await Promise.all([
      pms.request<Array<Record<string, unknown>>>('GET', `/hotels/${request.params.hotelId}/room-types`),
      pms.request<Array<ReservationLite>>('GET', `/hotels/${request.params.hotelId}/reservations?from=${from}&to=${to}`)
    ]);
    const rooms = roomTypes.reduce((acc, rt) => acc + Number(rt.total_rooms), 0);
    let nightsSold = 0;
    let travellers = 0;
    let revenueCents = 0;
    for (const res of reservations) {
      if (!BLOCKING.has(res.status)) continue;
      nightsSold += nightsBetween(res.checkIn, res.checkOut).length;
      travellers += res.adults + res.children;
      revenueCents += res.totalCents;
    }
    const csv = [
      'periodo,habitaciones_plazas,noches_ocupadas,viajeros,ingresos_habitaciones_eur,ocupacion_pct',
      [query.month, rooms, nightsSold, travellers, (revenueCents / 100).toFixed(2), occupancyPct(nightsSold, rooms * daysInMonth) ?? ''].join(',')
    ].join('\n');
    reply.header('content-type', 'text/csv; charset=utf-8');
    return csv;
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/hotels/:hotelId/alerts', async (request) => {
    const input = z
      .object({
        revparBelowCents: z.coerce.number().int().min(1).default(5000),
        from: isoDate.optional(),
        to: isoDate.optional()
      })
      .parse(request.query);
    const to = input.to ?? new Date().toISOString().slice(0, 10);
    const fromDate = new Date(`${to}T00:00:00Z`);
    fromDate.setUTCDate(fromDate.getUTCDate() - 30);
    const from = input.from ?? fromDate.toISOString().slice(0, 10);
    if (to <= from) throw ValidationError('to must be after from');
    const nights = nightsBetween(from, to);
    const [roomTypes, reservations] = await Promise.all([
      pms.request<Array<Record<string, unknown>>>('GET', `/hotels/${request.params.hotelId}/room-types`),
      pms.request<Array<ReservationLite>>('GET', `/hotels/${request.params.hotelId}/reservations?from=${from}&to=${to}`)
    ]);
    const roomsAvailable = roomTypes.reduce((acc, rt) => acc + Number(rt.total_rooms) * nights.length, 0);
    let roomRevenueCents = 0;
    for (const res of reservations) {
      if (!BLOCKING.has(res.status)) continue;
      const stayNights = nightsBetween(res.checkIn, res.checkOut);
      const overlap = stayNights.filter((n) => n >= from && n < to);
      for (const night of overlap) roomRevenueCents += Math.round(res.totalCents / stayNights.length);
    }
    const revpar = revparCents(roomRevenueCents, roomsAvailable);
    const alerts: Array<{ type: string; severity: string; message: string; value?: number }> = [];
    if (revpar !== null && revpar < input.revparBelowCents) {
      alerts.push({
        type: 'revpar_below_threshold',
        severity: 'warning',
        message: `RevPAR ${(revpar / 100).toFixed(2)} EUR below threshold ${(input.revparBelowCents / 100).toFixed(2)} EUR for ${from}..${to}`,
        value: revpar
      });
    }
    return { hotelId: request.params.hotelId, from, to, revparCents: revpar, thresholdCents: input.revparBelowCents, alerts };
  });
}
