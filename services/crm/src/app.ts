import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cast, Db, OutboxPoller, PmsClient, ConflictError, NotFoundError, type OutboxEventPayload } from '@sistema/service-kit';

export const LOYALTY_CENTS_PER_POINT = 1000;

export function renderTemplate(body: string, vars: Record<string, string>): string {
  return body.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? '');
}

export function pointsForCharge(amountCents: number): number {
  return Math.floor(amountCents / LOYALTY_CENTS_PER_POINT);
}

export async function upsertProfile(db: Db, pms: PmsClient, hotelId: string, guestId: string): Promise<string> {
  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM profiles WHERE hotel_id = $1 AND pms_guest_id = $2',
    [hotelId, guestId]
  );
  if (existing) {
    await db.query('UPDATE profiles SET stays = stays + 1, last_seen_at = now() WHERE id = $1', [existing.id]);
    return existing.id;
  }
  const guest = await pms.request<Record<string, unknown>>('GET', `/guests/${guestId}`);
  const id = randomUUID();
  await db.query(
    `INSERT INTO profiles (id, hotel_id, pms_guest_id, email, first_name, last_name, language, stays, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 1, now())
     ON CONFLICT (hotel_id, pms_guest_id) DO NOTHING`,
    [id, hotelId, guestId, guest.email ?? null, guest.first_name ?? null, guest.last_name ?? null, guest.language ?? null]
  );
  const accountId = randomUUID();
  await db.query(
    `INSERT INTO loyalty_accounts (id, hotel_id, profile_id)
     SELECT $1, $2, id FROM profiles WHERE hotel_id = $3 AND pms_guest_id = $4
     ON CONFLICT (profile_id) DO NOTHING`,
    [accountId, hotelId, hotelId, guestId]
  );
  return id;
}

export function createCrmEventHandlers(db: Db, pms: PmsClient): Record<string, (event: OutboxEventPayload) => Promise<void>> {
  return {
    'reservation.created': async (event) => {
      const payload = event.payload as { hotelId?: string; guestId?: string };
      if (!payload.hotelId || !payload.guestId) return;
      await upsertProfile(db, pms, payload.hotelId, payload.guestId);
    },
    'reservation.transferred': async (event) => {
      const payload = event.payload as {
        hotelId?: string;
        guestId?: string;
        toHotelId?: string;
        newGuestId?: string;
      };
      if (!payload.hotelId || !payload.guestId || !payload.toHotelId || !payload.newGuestId) return;
      const newProfileId = await upsertProfile(db, pms, payload.toHotelId, payload.newGuestId);
      const sourceProfile = await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM profiles WHERE hotel_id = $1 AND pms_guest_id = $2',
        [payload.hotelId, payload.guestId]
      );
      if (!sourceProfile) return;
      await db.query('UPDATE profiles SET vip = $2, preferences = $3 WHERE id = $1', [
        newProfileId,
        sourceProfile.vip ?? false,
        JSON.stringify(sourceProfile.preferences ?? {})
      ]);
      const sourceAccount = await db.queryOne<{ id: string; points: number }>(
        'SELECT id, points FROM loyalty_accounts WHERE profile_id = $1',
        [sourceProfile.id as string]
      );
      const targetAccount = await db.queryOne<{ id: string }>(
        'SELECT id FROM loyalty_accounts WHERE profile_id = $1',
        [newProfileId]
      );
      if (!sourceAccount || !targetAccount || sourceAccount.points <= 0) return;
      await db.transaction(async (tx) => {
        await tx.query('UPDATE loyalty_accounts SET points = 0 WHERE id = $1', [sourceAccount.id]);
        await tx.query('UPDATE loyalty_accounts SET points = points + $1 WHERE id = $2', [
          sourceAccount.points,
          targetAccount!.id
        ]);
        await tx.query('INSERT INTO loyalty_ledger (id, account_id, delta, reason) VALUES ($1, $2, $3, $4)', [
          randomUUID(),
          sourceAccount.id,
          -sourceAccount.points,
          'reservation.transferred (out)'
        ]);
        await tx.query('INSERT INTO loyalty_ledger (id, account_id, delta, reason) VALUES ($1, $2, $3, $4)', [
          randomUUID(),
          targetAccount!.id,
          sourceAccount.points,
          'reservation.transferred (in)'
        ]);
      });
    },
    'charge.posted': async (event) => {
      const payload = event.payload as { reservationId?: string; amountCents?: number };
      if (!payload.reservationId || !payload.amountCents) return;
      const reservation = await pms.request<Record<string, unknown>>('GET', `/reservations/by-id/${payload.reservationId}`);
      const points = pointsForCharge(payload.amountCents);
      if (points <= 0) return;
      const account = await db.queryOne<{ id: string }>(
        'SELECT id FROM loyalty_accounts WHERE profile_id IN (SELECT id FROM profiles WHERE hotel_id = $1 AND pms_guest_id = $2)',
        [reservation.hotelId, reservation.guestId]
      );
      if (!account) return;
      await db.query('UPDATE loyalty_accounts SET points = points + $1 WHERE id = $2', [points, account.id]);
      await db.query('INSERT INTO loyalty_ledger (id, account_id, delta, reason) VALUES ($1, $2, $3, $4)', [
        randomUUID(), account.id, points, 'charge.posted'
      ]);
    }
  };
}

export async function registerRoutes(app: FastifyInstance, db: Db, pms: PmsClient, poller: OutboxPoller): Promise<void> {
  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/profiles', async (request) => {
    return cast(await db.query('SELECT * FROM profiles WHERE hotel_id = $1 ORDER BY created_at DESC LIMIT 200', [request.params.hotelId]));
  });

  app.patch<{ Params: { id: string }; Body: unknown }>('/profiles/:id', async (request) => {
    const input = z
      .object({
        vip: z.coerce.boolean().optional(),
        preferences: z.record(z.string(), z.unknown()).optional()
      })
      .parse(request.body);
    const row = await db.queryOne(
      'UPDATE profiles SET vip = COALESCE($1, vip), preferences = COALESCE($2::jsonb, preferences) WHERE id = $3 RETURNING *',
      [input.vip ?? null, input.preferences ? JSON.stringify(input.preferences) : null, request.params.id]
    );
    if (!row) throw NotFoundError(`profile ${request.params.id} not found`);
    return row;
  });

  app.delete<{ Params: { id: string } }>('/profiles/:id', async (request) => {
    const row = await db.queryOne('SELECT * FROM profiles WHERE id = $1', [request.params.id]);
    if (!row) throw NotFoundError(`profile ${request.params.id} not found`);
    await db.query('DELETE FROM segment_members WHERE profile_id = $1', [request.params.id]);
    await db.query('DELETE FROM loyalty_ledger WHERE account_id IN (SELECT id FROM loyalty_accounts WHERE profile_id = $1)', [request.params.id]);
    await db.query('DELETE FROM loyalty_accounts WHERE profile_id = $1', [request.params.id]);
    await db.query('DELETE FROM profiles WHERE id = $1', [request.params.id]);
    return { erased: true, id: request.params.id };
  });

  app.post<{ Params: { hotelId: string }; Body: unknown }>('/hotels/:hotelId/segments', async (request, reply) => {
    const input = z.object({ name: z.string().min(1), description: z.string().optional() }).parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne('INSERT INTO segments (id, hotel_id, name, description) VALUES ($1, $2, $3, $4) RETURNING *', [
      id, request.params.hotelId, input.name, input.description ?? null
    ]);
    reply.code(201);
    return row;
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/segments/:id/members', async (request, reply) => {
    const input = z.object({ profileId: z.string().uuid() }).parse(request.body);
    const segment = await db.queryOne('SELECT * FROM segments WHERE id = $1', [request.params.id]);
    if (!segment) throw NotFoundError(`segment ${request.params.id} not found`);
    await db.query('INSERT INTO segment_members (segment_id, profile_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
      request.params.id, input.profileId
    ]);
    reply.code(201);
    return { segmentId: request.params.id, profileId: input.profileId };
  });

  app.get<{ Params: { id: string } }>('/segments/:id/members', async (request) => {
    return cast(
      await db.query(
        'SELECT p.* FROM segment_members m JOIN profiles p ON p.id = m.profile_id WHERE m.segment_id = $1',
        [request.params.id]
      )
    );
  });

  app.post<{ Body: unknown }>('/reviews', async (request, reply) => {
    const input = z
      .object({
        hotelId: z.string().uuid(),
        profileId: z.string().uuid().optional(),
        source: z.enum(['tripadvisor', 'google', 'booking_com', 'survey']),
        rating: z.coerce.number().int().min(1).max(5),
        comment: z.string().optional()
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO reviews (id, hotel_id, profile_id, source, rating, comment) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [id, input.hotelId, input.profileId ?? null, input.source, input.rating, input.comment ?? null]
    );
    reply.code(201);
    return row;
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/reviews/:id/respond', async (request) => {
    const input = z.object({ responseText: z.string().min(1) }).parse(request.body);
    const row = await db.queryOne('UPDATE reviews SET response_text = $1 WHERE id = $2 RETURNING *', [input.responseText, request.params.id]);
    if (!row) throw NotFoundError(`review ${request.params.id} not found`);
    return row;
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/reviews/summary', async (request) => {
    const rows = await db.query(
      'SELECT source, COUNT(*) AS count, AVG(rating)::numeric(4,2) AS avg_rating FROM reviews WHERE hotel_id = $1 GROUP BY source',
      [request.params.hotelId]
    );
    const overall = await db.queryOne<{ avg: string | null; count: string }>(
      'SELECT AVG(rating)::numeric(4,2) AS avg, COUNT(*) AS count FROM reviews WHERE hotel_id = $1',
      [request.params.hotelId]
    );
    return { bySource: cast(rows), overallAvgRating: overall?.avg ? Number(overall.avg) : null, total: Number(overall?.count ?? 0) };
  });

  app.post<{ Body: unknown }>('/upsell', async (request, reply) => {
    const input = z
      .object({
        hotelId: z.string().uuid(),
        reservationCode: z.string().min(1),
        name: z.string().min(1),
        description: z.string().optional(),
        priceCents: z.coerce.number().int().min(1)
      })
      .parse(request.body);
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO upsell_offers (id, hotel_id, reservation_code, name, description, price_cents) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [id, input.hotelId, input.reservationCode, input.name, input.description ?? null, input.priceCents]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { code: string } }>('/reservations/:code/upsell', async (request) => {
    return cast(await db.query("SELECT * FROM upsell_offers WHERE reservation_code = $1 AND status = 'offered'", [request.params.code]));
  });

  app.post<{ Params: { id: string } }>('/upsell/:id/accept', async (request) => {
    const offer = await db.queryOne('SELECT * FROM upsell_offers WHERE id = $1', [request.params.id]);
    if (!offer) throw NotFoundError(`offer ${request.params.id} not found`);
    if (offer.status !== 'offered') throw ConflictError(`offer is ${String(offer.status)}`);
    const row = await db.queryOne("UPDATE upsell_offers SET status = 'accepted', resolved_at = now() WHERE id = $1 RETURNING *", [request.params.id]);
    await pms.request('POST', `/reservations/${String(offer.reservation_code)}/charges`, {
      description: `Upsell: ${String(offer.name)}`,
      amountCents: offer.price_cents as number
    });
    return row;
  });

  app.post<{ Params: { id: string } }>('/upsell/:id/decline', async (request) => {
    const row = await db.queryOne(
      "UPDATE upsell_offers SET status = 'declined', resolved_at = now() WHERE id = $1 AND status = 'offered' RETURNING *",
      [request.params.id]
    );
    if (!row) throw NotFoundError(`open offer ${request.params.id} not found`);
    return row;
  });

  app.get<{ Params: { profileId: string } }>('/loyalty/:profileId', async (request) => {
    const account = await db.queryOne('SELECT * FROM loyalty_accounts WHERE profile_id = $1', [request.params.profileId]);
    if (!account) throw NotFoundError(`loyalty account for profile ${request.params.profileId} not found`);
    const ledger = await db.query('SELECT * FROM loyalty_ledger WHERE account_id = $1 ORDER BY created_at DESC LIMIT 50', [account.id]);
    return { ...account, ledger: cast(ledger) };
  });

  app.post<{ Params: { profileId: string }; Body: unknown }>('/loyalty/:profileId/redeem', async (request) => {
    const input = z.object({ points: z.coerce.number().int().min(1) }).parse(request.body);
    const account = await db.queryOne('SELECT * FROM loyalty_accounts WHERE profile_id = $1', [request.params.profileId]);
    if (!account) throw NotFoundError(`loyalty account for profile ${request.params.profileId} not found`);
    if (Number(account.points) < input.points) throw ConflictError('insufficient points');
    await db.query('UPDATE loyalty_accounts SET points = points - $1 WHERE id = $2', [input.points, account.id]);
    await db.query('INSERT INTO loyalty_ledger (id, account_id, delta, reason) VALUES ($1, $2, $3, $4)', [
      randomUUID(), account.id, -input.points, 'redeemed'
    ]);
    const row = await db.queryOne('SELECT * FROM loyalty_accounts WHERE id = $1', [account.id]);
    return row;
  });

  app.post<{ Body: unknown }>('/campaigns', async (request, reply) => {
    const input = z
      .object({
        hotelId: z.string().uuid(),
        segmentId: z.string().uuid(),
        name: z.string().min(1),
        channel: z.enum(['email', 'sms', 'whatsapp']).default('email'),
        subject: z.string().optional(),
        body: z.string().min(1)
      })
      .parse(request.body);
    const segment = await db.queryOne('SELECT * FROM segments WHERE id = $1 AND hotel_id = $2', [input.segmentId, input.hotelId]);
    if (!segment) throw NotFoundError(`segment ${input.segmentId} not found`);
    const row = await db.queryOne(
      "INSERT INTO campaigns (id, hotel_id, segment_id, name, channel, subject, body) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *",
      [randomUUID(), input.hotelId, input.segmentId, input.name, input.channel, input.subject ?? null, input.body]
    );
    reply.code(201);
    return row;
  });

  app.post<{ Params: { id: string } }>('/campaigns/:id/send', async (request) => {
    const campaign = await db.queryOne('SELECT * FROM campaigns WHERE id = $1', [request.params.id]);
    if (!campaign) throw NotFoundError(`campaign ${request.params.id} not found`);
    if (campaign.status === 'sent') throw ConflictError('campaign already sent');
    const members = await db.query(
      `SELECT p.id, p.email, p.first_name AS "firstName", p.last_name AS "lastName"
       FROM segment_members sm JOIN profiles p ON p.id = sm.profile_id
       WHERE sm.segment_id = $1 AND p.email IS NOT NULL AND p.anonymized_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM consents c
           WHERE c.profile_id = p.id AND c.consent_type = 'marketing' AND c.granted = false
         )`,
      [campaign.segment_id]
    );
    let sent = 0;
    for (const member of cast<{ id: string; email: string; firstName: string; lastName: string }>(members)) {
      const body = renderTemplate(String(campaign.body), {
        guestFirstName: member.firstName ?? '',
        guestLastName: member.lastName ?? ''
      });
      await db.query(
        `INSERT INTO campaign_sends (id, campaign_id, profile_id) VALUES ($1, $2, $3)
         ON CONFLICT (campaign_id, profile_id) DO NOTHING`,
        [randomUUID(), campaign.id, member.id]
      );
      await db.query(
        `INSERT INTO messages (id, hotel_id, guest_email, channel, template_code, body, status, trigger_source)
         VALUES ($1, $2, $3, $4, $5, $6, 'sent', $7)`,
        [randomUUID(), campaign.hotel_id, member.email, campaign.channel, `campaign:${campaign.name}`, body, `campaign:${campaign.id}`]
      );
      sent += 1;
    }
    const row = await db.queryOne("UPDATE campaigns SET status = 'sent', sent_at = now() WHERE id = $1 RETURNING *", [campaign.id]);
    return { campaign: row, recipients: sent };
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/campaigns', async (request) => {
    return cast(
      await db.query('SELECT * FROM campaigns WHERE hotel_id = $1 ORDER BY created_at DESC LIMIT 100', [request.params.hotelId])
    );
  });

  app.get<{ Params: { id: string } }>('/campaigns/:id', async (request) => {
    const campaign = await db.queryOne('SELECT * FROM campaigns WHERE id = $1', [request.params.id]);
    if (!campaign) throw NotFoundError(`campaign ${request.params.id} not found`);
    const sends = await db.queryOne<{ count: string }>('SELECT COUNT(*) AS count FROM campaign_sends WHERE campaign_id = $1', [
      campaign.id
    ]);
    return { ...campaign, recipients: Number(sends?.count ?? 0) };
  });

  app.post<{ Body: unknown }>('/surveys/nps', async (request, reply) => {
    const input = z
      .object({
        hotelId: z.string().uuid(),
        reservationCode: z.string().min(1).optional(),
        score: z.coerce.number().int().min(0).max(10),
        comment: z.string().optional()
      })
      .parse(request.body);
    const profile = input.reservationCode
      ? await db.queryOne(
          `SELECT p.id FROM profiles p
           JOIN reservations r ON r.hotel_id = p.hotel_id
           JOIN guests g ON g.id = r.guest_id
           WHERE r.code = $1 AND p.pms_guest_id = g.id`,
          [input.reservationCode]
        )
      : null;
    const id = randomUUID();
    await db.query(
      'INSERT INTO nps_surveys (id, hotel_id, reservation_code, profile_id, score, comment) VALUES ($1, $2, $3, $4, $5, $6)',
      [id, input.hotelId, input.reservationCode ?? null, profile?.id ?? null, input.score, input.comment ?? null]
    );
    reply.code(201);
    return { id, profileId: profile?.id ?? null };
  });

  app.get<{ Params: { hotelId: string } }>('/hotels/:hotelId/nps', async (request) => {
    const rows = await db.query('SELECT score FROM nps_surveys WHERE hotel_id = $1', [request.params.hotelId]);
    const scores = cast<{ score: number }>(rows).map((r) => Number(r.score));
    const total = scores.length;
    if (total === 0) return { hotelId: request.params.hotelId, responses: 0, nps: null, promotersPct: null, passivesPct: null, detractorsPct: null };
    const promoters = scores.filter((s) => s >= 9).length;
    const detractors = scores.filter((s) => s <= 6).length;
    const nps = Math.round(((promoters - detractors) / total) * 1000) / 10;
    return {
      hotelId: request.params.hotelId,
      responses: total,
      nps,
      promotersPct: Math.round((promoters / total) * 10000) / 100,
      passivesPct: Math.round(((total - promoters - detractors) / total) * 10000) / 100,
      detractorsPct: Math.round((detractors / total) * 10000) / 100
    };
  });

  app.get<{ Querystring: unknown }>('/loyalty/consolidated', async (request) => {
    const input = z.object({ email: z.string().email() }).parse(request.query);
    const accounts = await db.query(
      `SELECT a.id, a.hotel_id AS "hotelId", h.name AS "hotelName", a.points, p.id AS "profileId",
              p.first_name AS "firstName", p.last_name AS "lastName", p.vip
       FROM loyalty_accounts a
       JOIN profiles p ON p.id = a.profile_id
       JOIN hotels h ON h.id = a.hotel_id
       WHERE LOWER(p.email) = LOWER($1) AND p.anonymized_at IS NULL
       ORDER BY a.points DESC`,
      [input.email]
    );
    const list = cast<{ points: number }>(accounts);
    return {
      email: input.email,
      totalPoints: list.reduce((acc, a) => acc + Number(a.points), 0),
      accounts
    };
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/profiles/:id/consents', async (request, reply) => {
    const input = z
      .object({
        consentType: z.enum(['marketing', 'profiling', 'third_party_sharing']),
        granted: z.coerce.boolean(),
        source: z.string().optional()
      })
      .parse(request.body);
    const profile = await db.queryOne('SELECT id FROM profiles WHERE id = $1', [request.params.id]);
    if (!profile) throw NotFoundError(`profile ${request.params.id} not found`);
    const row = await db.queryOne(
      `INSERT INTO consents (id, profile_id, consent_type, granted, source)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (profile_id, consent_type) DO UPDATE SET granted = EXCLUDED.granted, source = EXCLUDED.source, created_at = now()
       RETURNING *`,
      [randomUUID(), request.params.id, input.consentType, input.granted, input.source ?? null]
    );
    reply.code(201);
    return row;
  });

  app.get<{ Params: { id: string } }>('/profiles/:id/consents', async (request) => {
    const profile = await db.queryOne('SELECT id FROM profiles WHERE id = $1', [request.params.id]);
    if (!profile) throw NotFoundError(`profile ${request.params.id} not found`);
    return cast(await db.query('SELECT * FROM consents WHERE profile_id = $1 ORDER BY created_at DESC', [request.params.id]));
  });

  app.get<{ Params: { id: string } }>('/profiles/:id/export', async (request) => {
    const profile = await db.queryOne('SELECT * FROM profiles WHERE id = $1', [request.params.id]);
    if (!profile) throw NotFoundError(`profile ${request.params.id} not found`);
    const [consents, segments, loyalty, ledger, reviews] = await Promise.all([
      db.query('SELECT * FROM consents WHERE profile_id = $1', [request.params.id]),
      db.query('SELECT s.* FROM segment_members m JOIN segments s ON s.id = m.segment_id WHERE m.profile_id = $1', [request.params.id]),
      db.queryOne('SELECT * FROM loyalty_accounts WHERE profile_id = $1', [request.params.id]),
      db.query(
        'SELECT l.* FROM loyalty_ledger l JOIN loyalty_accounts a ON a.id = l.account_id WHERE a.profile_id = $1',
        [request.params.id]
      ),
      db.query('SELECT * FROM reviews WHERE profile_id = $1', [request.params.id])
    ]);
    return {
      exportedAt: new Date().toISOString(),
      profile: cast([profile])[0],
      consents: cast(consents),
      segments: cast(segments),
      loyalty: loyalty ? { account: cast([loyalty])[0], ledger: cast(ledger) } : null,
      reviews: cast(reviews)
    };
  });

  app.post<{ Querystring: { inactiveYears?: string } }>('/admin/anonymize', async (request) => {
    const input = z
      .object({ inactiveYears: z.coerce.number().int().min(0).max(100).default(3) })
      .parse(request.query);
    const candidates = await db.query(
      `SELECT id FROM profiles
       WHERE anonymized_at IS NULL
         AND (last_seen_at IS NULL OR last_seen_at < now() - ($1 || ' years')::interval)`,
      [String(input.inactiveYears)]
    );
    let anonymized = 0;
    for (const row of cast<{ id: string }>(candidates)) {
      await db.query(
        `UPDATE profiles
         SET email = NULL, first_name = NULL, last_name = NULL, preferences = '{}'::jsonb,
             anonymized_at = now()
         WHERE id = $1`,
        [row.id]
      );
      anonymized += 1;
    }
    return { anonymized, inactiveYears: input.inactiveYears };
  });

  poller.start();
}
