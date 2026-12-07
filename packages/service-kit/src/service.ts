import Fastify, { type FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { AppError } from '@sistema/shared';
import { createLogger } from './logger';
import { createMetrics, type Metrics } from './metrics';
import { requestIdFromHeaders } from './tracing';
import { Db } from './db';

export interface ServiceOptions {
  name: string;
  version?: string;
  db: Db;
  apiKey?: string;
}

export interface CreatedService {
  app: FastifyInstance;
  registered: Promise<void>;
}

export function createService(options: ServiceOptions, register: (app: FastifyInstance, db: Db) => Promise<void> | void): FastifyInstance {
  const created = createServiceAsync(options, register);
  if (created.registered) {
    void created.registered.catch((err) => {
      created.app.log.error(err, 'route registration failed');
      process.exit(1);
    });
  }
  return created.app;
}

export function createServiceAsync(options: ServiceOptions, register: (app: FastifyInstance, db: Db) => Promise<void> | void): CreatedService {
  const logger = createLogger({ service: options.name });
  const metrics: Metrics = createMetrics(options.name);
  const app = Fastify({
    logger: logger,
    genReqId: (req) => requestIdFromHeaders(req.headers) ?? randomUUID()
  });

  app.get('/healthz', async () => ({ status: 'ok', service: options.name }));
  metrics.register(app as unknown as FastifyInstance);

  void app.register(swagger, {
    openapi: {
      info: {
        title: `SistemaHoteles — ${options.name}`,
        description: `API del servicio ${options.name} de la suite SistemaHoteles.`,
        version: options.version ?? '1.0.0'
      },
      tags: [{ name: options.name }]
    }
  });
  void app.register(swaggerUi, { routePrefix: '/docs' });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
    if (request.url === '/healthz' || request.url === '/metrics') return;
    if (!options.apiKey) return;
    const provided = request.headers['x-api-key'];
    if (provided !== options.apiKey) {
      await reply.code(401).send({ error: 'unauthorized', message: 'invalid or missing x-api-key' });
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const err = error as Error & { statusCode?: number; code?: string };
    if (err.name === 'ZodError') {
      return reply.code(400).send({ error: 'validation_error', message: err.message });
    }
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({ error: error.code, message: error.message });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: err.code ?? 'bad_request', message: err.message });
    }
    request.log.error(error);
    return reply.code(500).send({ error: 'internal_error', message: 'unexpected server error' });
  });

  const registered = Promise.resolve(register(app as unknown as FastifyInstance, options.db)).catch((err) => {
    logger.error({ err }, 'route registration failed');
    throw err;
  });

  return { app: app as unknown as FastifyInstance, registered };
}

export async function runService(options: Omit<ServiceOptions, 'db'> & { databaseUrl?: string; register: (app: FastifyInstance, db: Db) => Promise<void> | void }): Promise<void> {
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const db = new Db(databaseUrl);
  await db.migrate(undefined, options.name);
  const created = createServiceAsync({ ...options, db }, options.register);
  try {
    await created.registered;
  } catch {
    process.exit(1);
  }
  const app = created.app;
  await app.ready();
  const port = Number(process.env.PORT ?? 3000);

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      app.close().finally(() => db.close().finally(() => process.exit(0)));
    });
  }

  await app.listen({ port, host: '0.0.0.0' });
  app.log.info(`${options.name} listening on :${port}`);
}
