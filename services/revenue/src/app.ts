import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { nightsBetween, forecastOccupancy, blendedOccupancyPct, type OccupancyPoint } from '@sistema/shared';
import { cast, Db, PmsClient, NotFoundError, ValidationError } from '@sistema/service-kit';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export function occupancyUpliftBps(occupancyPct: number): number {
  if (occupancyPct >= 90) return 2000;
  if (occupancyPct >= 75) return 1000;
  if (occupancyPct >= 50) return 0;
  return -1000;
}

export function compsetAdjustmentBps(compsetIndex: number | null): number {
  if (compsetIndex === null) return 0;
  if (compsetIndex >= 110) return 500;
  if (compsetIndex <= 90) return -500;
  return 0;
}

export function suggestedPriceCents(basePriceCents: number, occupancyPct: number, compsetIndex: number | null): number {
  const bps = occupancyUpliftBps(occupancyPct) + compsetAdjustmentBps(compsetIndex);
  return Math.max(Math.round((basePriceCents * (10000 + bps)) / 10000), 100);
}

export interface Recommendation {
  ratePlanId: string;
  ratePlanCode: string;
  roomTypeCode: string;
  basePriceCents: number;
  suggestedPriceCents: number;
  occupancyPct: number;
  currentOccupancyPct: number;
  forecastOccupancyPct: number | null;
  compsetIndex: number | null;
}

export async function computeCompsetIndex(
  db: Db,
  pms: PmsClient,
  hotelId: string,
  from: string,
  to: string
): Promise<{ ourAvgPriceCents: number | null; marketAvgPriceCents: number | null; marketIndex: number | null; competitors: Array<{ competitor: string; avgPriceCents: number; index: number | null }> }> {
  const rows = await db.query(
    `SELECT competitor, AVG(price_cents)::numeric AS avg_cents
     FROM compset_rates
     WHERE hotel_id = $1 AND stay_date >= $2::date AND stay_date < $3::date
     GROUP BY competitor`,
    [hotelId, from, to]
  );
  const plans = (await pms.request<Array<Record<string, unknown>>>('GET', `/hotels/${hotelId}/rate-plans`)) ?? [];
  const ourAvg = plans.length
    ? plans.reduce((acc, p) => acc + Number(p.base_price_cents), 0) / plans.length
    : null;
  const competitors = cast<{ competitor: string; avg_cents: string }>(rows).map((r) => ({
    competitor: r.competitor,
    avgPriceCents: Math.round(Number(r.avg_cents)),
    index: ourAvg ? Math.round((Number(r.avg_cents) / ourAvg) * 10000) / 100 : null
  }));
  const marketAvg = competitors.length
    ? Math.round(competitors.reduce((acc, c) => acc + c.avgPriceCents, 0) / competitors.length)
    : null;
  return {
    ourAvgPriceCents: ourAvg === null ? null : Math.round(ourAvg),
    marketAvgPriceCents: marketAvg,
    marketIndex: ourAvg && marketAvg ? Math.round((marketAvg / ourAvg) * 10000) / 100 : null,
    competitors
  };
}

export async function computeHistoricalOccupancy(pms: PmsClient, hotelId: string, from: string, to: string): Promise<OccupancyPoint[]> {
  const availability = (await pms.request<Record<string, unknown>>(
    'GET',
    `/hotels/${hotelId}/availability?from=${from}&to=${to}`
  )) as { roomTypes?: Array<{ totalRooms: number; nights: Array<{ date: string; available: number; total: number }> }> };
  const roomTypes = availability.roomTypes ?? [];
  const byDate = new Map<string, { occupied: number; total: number }>();
  for (const rt of roomTypes) {
    for (const night of rt.nights) {
      const entry = byDate.get(night.date) ?? { occupied: 0, total: 0 };
      entry.occupied += night.total - night.available;
      entry.total += night.total;
      byDate.set(night.date, entry);
    }
  }
  return Array.from(byDate.entries())
    .map(([date, v]) => ({ date, occupiedPct: v.total === 0 ? 0 : Math.round((v.occupied / v.total) * 10000) / 100 }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export async function computeRecommendations(
  db: Db,
  pms: PmsClient,
  hotelId: string,
  checkIn: string,
  checkOut: string
): Promise<Recommendation[]> {
  const nights = nightsBetween(checkIn, checkOut);
  const availability = (await pms.request<Record<string, unknown>>(
    'GET',
    `/hotels/${hotelId}/availability?from=${checkIn}&to=${checkOut}`
  )) as { roomTypes?: Array<{ id: string; code: string; totalRooms: number; nights: Array<{ date: string; available: number; total: number }> }> };
  const plans = (await pms.request<Array<Record<string, unknown>>>('GET', `/hotels/${hotelId}/rate-plans`)) ?? [];
  const indexRes = await computeCompsetIndex(db, pms, hotelId, checkIn, checkOut);

  const historyFrom = new Date(`${checkIn}T00:00:00Z`);
  historyFrom.setUTCDate(historyFrom.getUTCDate() - 56);
  const historyTo = new Date(`${checkIn}T00:00:00Z`);
  const history = await computeHistoricalOccupancy(
    pms,
    hotelId,
    historyFrom.toISOString().slice(0, 10),
    historyTo.toISOString().slice(0, 10)
  ).catch(() => [] as OccupancyPoint[]);
  const forecast = history.length >= 7 ? forecastOccupancy(history, nights) : [];
  const forecastMean = forecast.length
    ? Math.round(forecast.reduce((a, p) => a + p.occupiedPct, 0) / forecast.length * 100) / 100
    : null;

  const roomTypes = availability.roomTypes ?? [];
  return plans
    .map((plan) => {
      const rt = roomTypes.find((r) => r.id === plan.room_type_id);
      if (!rt || rt.totalRooms === 0) return null;
      const avgOccupancy = rt.nights.reduce((acc, n) => acc + (n.total - n.available) / n.total, 0) / nights.length;
      const currentPct = Math.round(avgOccupancy * 10000) / 100;
      const occupancyPct = forecastMean === null ? currentPct : blendedOccupancyPct(currentPct, forecastMean);
      const basePriceCents = Number(plan.base_price_cents);
      const suggested = suggestedPriceCents(basePriceCents, occupancyPct, indexRes.marketIndex);
      return {
        ratePlanId: String(plan.id),
        ratePlanCode: String(plan.code),
        roomTypeCode: rt.code,
        basePriceCents,
        suggestedPriceCents: suggested,
        occupancyPct,
        currentOccupancyPct: currentPct,
        forecastOccupancyPct: forecastMean,
        compsetIndex: indexRes.marketIndex
      };
    })
    .filter((r): r is Recommendation => r !== null);
}

export async function registerRoutes(app: FastifyInstance, db: Db, pms: PmsClient): Promise<void> {
  app.post<{ Params: { hotelId: string }; Body: unknown }>('/compset/:hotelId/rates', async (request, reply) => {
    const input = z
      .object({
        competitor: z.string().min(1),
        roomTypeCode: z.string().min(1),
        date: isoDate,
        priceCents: z.coerce.number().int().min(0)
      })
      .parse(request.body);
    const id = randomUUID();
    await db.query(
      `INSERT INTO compset_rates (id, hotel_id, competitor, room_type_code, stay_date, price_cents)
       VALUES ($1, $2, $3, $4, $5::date, $6)
       ON CONFLICT (hotel_id, competitor, room_type_code, stay_date) DO UPDATE SET price_cents = EXCLUDED.price_cents`,
      [id, request.params.hotelId, input.competitor, input.roomTypeCode, input.date, input.priceCents]
    );
    reply.code(201);
    return { id, ...input };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/compset/:hotelId/index', async (request) => {
    const query = z.object({ from: isoDate, to: isoDate }).parse(request.query);
    const result = await computeCompsetIndex(db, pms, request.params.hotelId, query.from, query.to);
    return {
      hotelId: request.params.hotelId,
      from: query.from,
      to: query.to,
      ...result
    };
  });

  app.get<{ Params: { hotelId: string }; Querystring: unknown }>('/compset/:hotelId/curve', async (request) => {
    const query = z.object({ from: isoDate, to: isoDate }).parse(request.query);
    const rows = await db.query(
      `SELECT stay_date::text AS date, AVG(price_cents)::numeric AS market_cents, COUNT(DISTINCT competitor) AS competitors
       FROM compset_rates
       WHERE hotel_id = $1 AND stay_date >= $2::date AND stay_date < $3::date
       GROUP BY stay_date ORDER BY stay_date`,
      [request.params.hotelId, query.from, query.to]
    );
    const plans = (await pms.request<Array<Record<string, unknown>>>('GET', `/hotels/${request.params.hotelId}/rate-plans`)) ?? [];
    const ourAvg = plans.length
      ? Math.round(plans.reduce((acc, p) => acc + Number(p.base_price_cents), 0) / plans.length)
      : null;
    return {
      hotelId: request.params.hotelId,
      from: query.from,
      to: query.to,
      ourAvgPriceCents: ourAvg,
      curve: cast<{ date: string; market_cents: string; competitors: string }>(rows).map((r) => ({
        date: r.date,
        marketAvgPriceCents: Math.round(Number(r.market_cents)),
        competitors: Number(r.competitors)
      }))
    };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/rms/:hotelId/recommendations', async (request) => {
    const input = z.object({ checkIn: isoDate, checkOut: isoDate }).parse(request.body);
    if (input.checkOut <= input.checkIn) throw ValidationError('checkOut must be after checkIn');
    const recommendations = await computeRecommendations(db, pms, request.params.hotelId, input.checkIn, input.checkOut);
    return { hotelId: request.params.hotelId, checkIn: input.checkIn, checkOut: input.checkOut, recommendations };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/rms/:hotelId/apply', async (request) => {
    const input = z
      .object({ ratePlanId: z.string().uuid(), checkIn: isoDate, checkOut: isoDate })
      .parse(request.body);
    const recommendations = await computeRecommendations(db, pms, request.params.hotelId, input.checkIn, input.checkOut);
    const rec = recommendations.find((r) => r.ratePlanId === input.ratePlanId);
    if (!rec) throw NotFoundError(`no recommendation for rate plan ${input.ratePlanId}`);
    const updated = await pms.request<Record<string, unknown>>('PATCH', `/rate-plans/${input.ratePlanId}`, {
      basePriceCents: rec.suggestedPriceCents
    });
    const id = randomUUID();
    await db.query(
      `INSERT INTO applied_recommendations (id, hotel_id, rate_plan_id, base_price_cents, new_price_cents, occupancy_pct, compset_index)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, request.params.hotelId, input.ratePlanId, rec.basePriceCents, rec.suggestedPriceCents, rec.occupancyPct, rec.compsetIndex]
    );
    return { appliedId: id, ratePlan: updated, previous: rec.basePriceCents, newPriceCents: rec.suggestedPriceCents };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/rms/:hotelId/autopilot/run', async (request) => {
    const input = z
      .object({
        checkIn: isoDate,
        checkOut: isoDate,
        maxDeltaPct: z.coerce.number().min(0).max(100).default(30)
      })
      .refine((v) => v.checkOut > v.checkIn, { message: 'checkOut must be after checkIn' })
      .parse(request.body);
    const recommendations = await computeRecommendations(db, pms, request.params.hotelId, input.checkIn, input.checkOut);
    const applied: Array<{ ratePlanId: string; ratePlanCode: string; previous: number; newPriceCents: number; deltaPct: number }> = [];
    let skipped = 0;
    for (const rec of recommendations) {
      const deltaPct = Math.round(((rec.suggestedPriceCents - rec.basePriceCents) / Math.max(rec.basePriceCents, 1)) * 10000) / 100;
      if (rec.suggestedPriceCents === rec.basePriceCents) {
        skipped += 1;
        continue;
      }
      if (Math.abs(deltaPct) > input.maxDeltaPct) {
        skipped += 1;
        continue;
      }
      await pms.request('PATCH', `/rate-plans/${rec.ratePlanId}`, { basePriceCents: rec.suggestedPriceCents });
      const id = randomUUID();
      await db.query(
        `INSERT INTO applied_recommendations (id, hotel_id, rate_plan_id, base_price_cents, new_price_cents, occupancy_pct, compset_index)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, request.params.hotelId, rec.ratePlanId, rec.basePriceCents, rec.suggestedPriceCents, rec.occupancyPct, rec.compsetIndex]
      );
      applied.push({
        ratePlanId: rec.ratePlanId,
        ratePlanCode: rec.ratePlanCode,
        previous: rec.basePriceCents,
        newPriceCents: rec.suggestedPriceCents,
        deltaPct
      });
    }
    return {
      hotelId: request.params.hotelId,
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      evaluated: recommendations.length,
      applied,
      skipped
    };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/crs/:hotelId/corporate-accounts', async (request, reply) => {
    const input = z
      .object({
        name: z.string().min(1),
        rateCode: z.string().min(1),
        discountPct: z.coerce.number().min(0).max(100).default(0)
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO corporate_accounts (id, hotel_id, name, rate_code, discount_pct) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [id, request.params.hotelId, input.name, input.rateCode, input.discountPct]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/crs/:hotelId/corporate-accounts', async (request) => {
    return cast(await db.query('SELECT * FROM corporate_accounts WHERE hotel_id = $1 ORDER BY name', [request.params.hotelId]));
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/crs/:hotelId/blocks', async (request, reply) => {
    const input = z
      .object({
        name: z.string().min(1),
        roomTypeId: z.string().uuid(),
        checkIn: isoDate,
        checkOut: isoDate,
        roomsAllotted: z.coerce.number().int().min(1)
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      `INSERT INTO blocks (id, hotel_id, name, room_type_id, check_in, check_out, rooms_allotted)
       VALUES ($1, $2, $3, $4, $5::date, $6::date, $7) RETURNING *`,
      [id, request.params.hotelId, input.name, input.roomTypeId, input.checkIn, input.checkOut, input.roomsAllotted]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/crs/:hotelId/blocks', async (request) => {
    return cast(await db.query('SELECT * FROM blocks WHERE hotel_id = $1 ORDER BY check_in', [request.params.hotelId]));
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/rms/:hotelId/forecast', async (request) => {
    const input = z.object({ from: isoDate, to: isoDate }).parse(request.body);
    if (input.to <= input.from) throw ValidationError('to must be after from');
    const historyFrom = new Date(`${input.from}T00:00:00Z`);
    historyFrom.setUTCDate(historyFrom.getUTCDate() - 56);
    const history = await computeHistoricalOccupancy(pms, request.params.hotelId, historyFrom.toISOString().slice(0, 10), input.from);
    const dates = nightsBetween(input.from, input.to);
    return {
      hotelId: request.params.hotelId,
      historyDays: history.length,
      forecast: forecastOccupancy(history, dates)
    };
  });

  app.post<{ Params: { hotelId: string } }>('/rms/:hotelId/overbooking-policy', async (request) => {
    const stats = (await pms.request<Record<string, unknown>>('GET', `/hotels/${request.params.hotelId}/no-show-stats`)) as {
      noShowPct?: number;
      totalReservations?: number;
    };
    if (!stats.totalReservations || stats.totalReservations < 10) {
      throw ValidationError('at least 10 reservations of history are required to set an overbooking policy');
    }
    const overbookingPct = Math.min(20, Math.max(0, Math.round(stats.noShowPct ?? 0)));
    const updated = (await pms.request<Record<string, unknown>>('PATCH', `/hotels/${request.params.hotelId}/policy`, {
      overbookingPct
    })) as { overbookingPct?: number };
    return { hotelId: request.params.hotelId, noShowPct: stats.noShowPct, overbookingPct: updated.overbookingPct };
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/crs/blocks/:id/pickup', async (request) => {
    const input = z.object({ rooms: z.coerce.number().int().min(1) }).parse(request.body);
    const block = await db.queryOne('SELECT * FROM blocks WHERE id = $1', [request.params.id]);
    if (!block) throw NotFoundError(`block ${request.params.id} not found`);
    if (block.status !== 'open') throw ValidationError('block is not open');
    const row = await db.queryOne(
      'UPDATE blocks SET pickup = pickup + $1 WHERE id = $2 RETURNING *',
      [input.rooms, request.params.id]
    );
    return row;
  });
}

export { isoDate };
