import { randomUUID, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { cast, Db, NotFoundError, UnauthorizedError, ValidationError, verifyJwt, signJwt, type JwtPayload } from '@sistema/service-kit';
import { generateTotpSecret, otpauthUrl, verifyTotp } from './totp';

export const ROLES = ['recepcion', 'gerente', 'direccion', 'housekeeper', 'fnb', 'finanzas', 'marketing'] as const;
export type Role = (typeof ROLES)[number];

const MANAGER_ROLES: Role[] = ['gerente', 'direccion'];

export interface ServiceRoute {
  prefix: string;
  upstream: string;
  apiKey?: string;
  minRole?: 'any' | 'manager';
  roles?: Role[];
}

export const DEFAULT_SERVICE_ROUTES: Array<{ name: string; port: number; minRole: 'any' | 'manager'; roles?: Role[] }> = [
  { name: 'core-pms', port: 3001, minRole: 'any', roles: ['recepcion', 'housekeeper', 'fnb', 'gerente', 'direccion'] },
  { name: 'booking-engine', port: 3002, minRole: 'any' },
  { name: 'channel-manager', port: 3003, minRole: 'any', roles: ['recepcion', 'marketing', 'gerente', 'direccion'] },
  { name: 'revenue', port: 3004, minRole: 'manager', roles: ['finanzas', 'marketing', 'gerente', 'direccion'] },
  { name: 'payments', port: 3005, minRole: 'any', roles: ['recepcion', 'finanzas', 'gerente', 'direccion'] },
  { name: 'ops', port: 3006, minRole: 'any', roles: ['housekeeper', 'recepcion', 'gerente', 'direccion'] },
  { name: 'fnb', port: 3007, minRole: 'any', roles: ['fnb', 'recepcion', 'gerente', 'direccion'] },
  { name: 'leisure', port: 3008, minRole: 'any', roles: ['fnb', 'recepcion', 'gerente', 'direccion'] },
  { name: 'crm', port: 3009, minRole: 'any', roles: ['marketing', 'recepcion', 'gerente', 'direccion'] },
  { name: 'messaging', port: 3010, minRole: 'any' },
  { name: 'checkin', port: 3011, minRole: 'any' },
  { name: 'finance', port: 3012, minRole: 'manager', roles: ['finanzas', 'gerente', 'direccion'] },
  { name: 'hr', port: 3013, minRole: 'manager' },
  { name: 'bi', port: 3014, minRole: 'manager', roles: ['finanzas', 'marketing', 'gerente', 'direccion'] },
  { name: 'hub', port: 3015, minRole: 'manager' },
  { name: 'infra', port: 3016, minRole: 'any', roles: ['housekeeper', 'recepcion', 'gerente', 'direccion'] },
  { name: 'dw', port: 3018, minRole: 'manager', roles: ['finanzas', 'gerente', 'direccion'] }
];

export function serviceRoutes(env: NodeJS.ProcessEnv = process.env): ServiceRoute[] {
  return DEFAULT_SERVICE_ROUTES.map(({ name, port, minRole, roles }) => ({
    prefix: `/v1/${name}`,
    upstream: env[`${name.toUpperCase().replace(/-/g, '_')}_URL`] ?? `http://localhost:${port}`,
    apiKey: env.UPSTREAM_API_KEY,
    minRole,
    roles
  }));
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

const RGPD_AUDIT_PATTERN = /\/v1\/crm\/(profiles|loyalty)/;

export async function auditAccess(db: Db, request: FastifyRequest, user: JwtPayload, action: string, resource: string): Promise<void> {
  await db.query('INSERT INTO rgpd_access_log (id, user_id, user_email, action, resource, ip) VALUES ($1, $2, $3, $4, $5, $6)', [
    randomUUID(), user.sub, user.email, action, resource, request.ip
  ]);
}

export function authenticate(header: string | undefined, jwtSecret: string): JwtPayload {
  if (!header?.startsWith('Bearer ')) throw UnauthorizedError('missing bearer token');
  let payload: JwtPayload | null = null;
  try {
    payload = verifyJwt(header.slice('Bearer '.length), jwtSecret);
  } catch {
    payload = null;
  }
  if (!payload) throw UnauthorizedError('invalid or expired token');
  return payload;
}

function roleAllowed(role: string, minRole: 'any' | 'manager' | undefined, allowlist: Role[] | undefined): boolean {
  if (MANAGER_ROLES.includes(role as Role)) return true;
  if (allowlist) return allowlist.includes(role as Role);
  if (minRole === 'manager') return false;
  return ROLES.includes(role as Role);
}

export async function registerRoutes(app: FastifyInstance, db: Db, options: { jwtSecret: string; routes: ServiceRoute[] }): Promise<void> {
  const cors = (await import('@fastify/cors')).default;
  const rateLimit = (await import('@fastify/rate-limit')).default;
  const replyFrom = (await import('@fastify/reply-from')).default;
  await app.register(cors, { origin: true });
  await app.register(rateLimit, {
    global: true,
    max: Number(process.env.RATE_LIMIT_MAX ?? 300),
    timeWindow: '1 minute'
  });
  for (const route of options.routes) {
    await app.register(
      async (scope) => {
        await (scope.register as unknown as (plugin: unknown, opts: Record<string, unknown>) => Promise<void>)(replyFrom, {
          base: route.upstream,
          undici: { connections: 32 }
        });
        scope.route({
          method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
          url: '/*',
          handler: async (request, reply) => {
            const rest = request.url.startsWith(route.prefix) ? request.url.slice(route.prefix.length) || '/' : request.url;
            return (reply as unknown as { from: (path: string) => unknown }).from(rest);
          }
        });
      },
      { prefix: route.prefix }
    );
  }

  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.url.startsWith('/v1/')) return;
    const route = options.routes.find((r) => request.url.startsWith(r.prefix));
    if (!route) return;
    const user = authenticate(request.headers.authorization, options.jwtSecret);
    if (!roleAllowed(user.role, route.minRole, route.roles)) {
      await reply.code(403).send({ error: 'forbidden', message: `role ${user.role} cannot access ${route.prefix}` });
      return;
    }
    request.headers['x-user-id'] = user.sub;
    request.headers['x-user-role'] = user.role;
    request.headers['x-user-email'] = user.email;
    if (route.apiKey) request.headers['x-api-key'] = route.apiKey;
  });

  app.addHook('onRequest', async (request: FastifyRequest) => {
    if (!RGPD_AUDIT_PATTERN.test(request.url) || request.method !== 'GET') return;
    try {
      const user = authenticate(request.headers.authorization, options.jwtSecret);
      await auditAccess(db, request, user, 'read', request.url);
    } catch {
      // authentication errors are handled by the auth hook
    }
  });

  app.post<{ Body: unknown }>('/auth/login', async (request) => {
    const input = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(request.body);
    const user = await db.queryOne<{
      id: string;
      email: string;
      password_hash: string;
      role: string;
      hotel_id: string | null;
      active: boolean;
      twofa_enabled: boolean;
    }>('SELECT * FROM users WHERE email = $1', [input.email]);
    if (!user || !user.active || !verifyPassword(input.password, user.password_hash)) {
      throw UnauthorizedError('invalid credentials');
    }
    if (user.twofa_enabled) {
      const challenge = signJwt({ sub: user.id, email: user.email, role: '2fa-challenge' }, options.jwtSecret, 300);
      return { twoFactorRequired: true, challengeToken: challenge };
    }
    const token = signJwt(
      { sub: user.id, email: user.email, role: user.role, hotelId: user.hotel_id ?? undefined },
      options.jwtSecret,
      12 * 3600
    );
    return { token, user: { id: user.id, email: user.email, role: user.role, hotelId: user.hotel_id } };
  });

  app.post<{ Body: unknown }>('/auth/2fa/verify', async (request) => {
    const input = z.object({ challengeToken: z.string().min(10), code: z.string().regex(/^\d{6}$/) }).parse(request.body);
    let payload: JwtPayload | null = null;
    try {
      payload = verifyJwt(input.challengeToken, options.jwtSecret);
    } catch {
      payload = null;
    }
    if (!payload || payload.role !== '2fa-challenge') throw UnauthorizedError('challenge expired or invalid, log in again');
    const user = await db.queryOne<{ id: string; email: string; role: string; hotel_id: string | null; twofa_secret: string | null }>(
      'SELECT * FROM users WHERE id = $1',
      [payload.sub]
    );
    if (!user?.twofa_secret || !verifyTotp(user.twofa_secret, input.code)) {
      throw UnauthorizedError('invalid 2FA code');
    }
    const token = signJwt(
      { sub: user.id, email: user.email, role: user.role, hotelId: user.hotel_id ?? undefined },
      options.jwtSecret,
      12 * 3600
    );
    return { token, user: { id: user.id, email: user.email, role: user.role, hotelId: user.hotel_id } };
  });

  app.post('/auth/2fa/setup', async (request) => {
    const caller = authenticate(request.headers.authorization, options.jwtSecret);
    if (caller.role === '2fa-challenge') throw UnauthorizedError('complete login first');
    const secret = generateTotpSecret();
    await db.query('UPDATE users SET twofa_secret = $2, twofa_enabled = false WHERE id = $1', [caller.sub, secret]);
    return { secret, otpauthUrl: otpauthUrl(caller.email, secret) };
  });

  app.post<{ Body: unknown }>('/auth/2fa/enable', async (request) => {
    const caller = authenticate(request.headers.authorization, options.jwtSecret);
    if (caller.role === '2fa-challenge') throw UnauthorizedError('complete login first');
    const input = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(request.body);
    const user = await db.queryOne<{ twofa_secret: string | null }>('SELECT twofa_secret FROM users WHERE id = $1', [caller.sub]);
    if (!user?.twofa_secret) throw ValidationError('run POST /auth/2fa/setup first');
    if (!verifyTotp(user.twofa_secret, input.code)) throw UnauthorizedError('invalid 2FA code');
    await db.query('UPDATE users SET twofa_enabled = true WHERE id = $1', [caller.sub]);
    return { ok: true, twoFactorEnabled: true };
  });

  app.post<{ Body: unknown }>('/auth/2fa/disable', async (request) => {
    const caller = authenticate(request.headers.authorization, options.jwtSecret);
    if (caller.role === '2fa-challenge') throw UnauthorizedError('complete login first');
    const input = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(request.body);
    const user = await db.queryOne<{ twofa_secret: string | null }>('SELECT twofa_secret FROM users WHERE id = $1', [caller.sub]);
    if (!user?.twofa_secret || !verifyTotp(user.twofa_secret, input.code)) throw UnauthorizedError('invalid 2FA code');
    await db.query('UPDATE users SET twofa_enabled = false, twofa_secret = NULL WHERE id = $1', [caller.sub]);
    return { ok: true, twoFactorEnabled: false };
  });

  app.get('/auth/users', async (request) => {
    const caller = authenticate(request.headers.authorization, options.jwtSecret);
    if (!MANAGER_ROLES.includes(caller.role as Role)) throw UnauthorizedError('only managers can list users');
    return cast(
      await db.query('SELECT id, email, role, hotel_id AS "hotelId", active, twofa_enabled AS "twoFactorEnabled", created_at AS "createdAt" FROM users ORDER BY created_at')
    );
  });

  app.patch<{ Params: { id: string }; Body: unknown }>('/auth/users/:id', async (request) => {
    const caller = authenticate(request.headers.authorization, options.jwtSecret);
    if (caller.role !== 'direccion') throw UnauthorizedError('only direccion can modify users');
    const input = z
      .object({
        role: z.enum(ROLES).optional(),
        active: z.boolean().optional()
      })
      .parse(request.body);
    if (input.role === undefined && input.active === undefined) throw ValidationError('nothing to update');
    const row = await db.queryOne(
      'UPDATE users SET role = COALESCE($2, role), active = COALESCE($3, active) WHERE id = $1 RETURNING id, email, role, hotel_id AS "hotelId", active',
      [request.params.id, input.role ?? null, input.active ?? null]
    );
    if (!row) throw NotFoundError(`user ${request.params.id} not found`);
    return row;
  });

  app.post<{ Body: unknown }>('/auth/users', async (request, reply) => {
    const input = z
      .object({
        email: z.string().email(),
        password: z.string().min(8),
        role: z.enum(ROLES),
        hotelId: z.string().uuid().optional()
      })
      .parse(request.body);
    const existing = await db.queryOne('SELECT id FROM users WHERE email = $1', [input.email]);
    if (existing) throw ValidationError('email already registered');
    const count = await db.queryOne<{ count: string }>('SELECT COUNT(*) AS count FROM users');
    const bootstrap = Number(count?.count ?? 0) === 0;
    if (!bootstrap) {
      const caller = authenticate(request.headers.authorization, options.jwtSecret);
      if (caller.role !== 'direccion') throw UnauthorizedError('only direccion can create users');
    }
    const id = randomUUID();
    const row = await db.queryOne(
      'INSERT INTO users (id, email, password_hash, role, hotel_id) VALUES ($1, $2, $3, $4, $5) RETURNING id, email, role, hotel_id, active, created_at',
      [id, input.email, hashPassword(input.password), input.role, input.hotelId ?? null]
    );
    if (!row) throw NotFoundError('user creation failed');
    reply.code(201);
    return cast([row])[0];
  });

  app.get('/rgpd/access-log', async (request) => {
    const caller = authenticate(request.headers.authorization, options.jwtSecret);
    if (caller.role !== 'direccion') throw UnauthorizedError('only direccion can view access log');
    return cast(await db.query('SELECT * FROM rgpd_access_log ORDER BY created_at DESC LIMIT 200'));
  });

  app.get('/v1', async () => ({
    services: options.routes.map((r) => ({ prefix: r.prefix, upstream: r.upstream, minRole: r.minRole ?? 'any' }))
  }));
}
