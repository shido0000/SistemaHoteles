import Fastify, { type FastifyInstance } from 'fastify';
import { AppError } from '@sistema/shared';
import { Db } from './db';

export interface ServiceOptions {
  name: string;
  db: Db;
  apiKey?: string;
}

export function createService(options: ServiceOptions, register: (app: FastifyInstance, db: Db) => Promise<void> | void): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get('/healthz', async () => ({ status: 'ok', service: options.name }));

  app.addHook('onRequest', async (request, reply) => {
    if (request.url === '/healthz') return;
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

  const registered = register(app, options.db);
  if (registered instanceof Promise) {
    void registered.catch((err) => {
      console.error(`[${options.name}] route registration failed`, err);
      process.exit(1);
    });
  }

  return app;
}

export async function runService(options: Omit<ServiceOptions, 'db'> & { databaseUrl?: string; register: (app: FastifyInstance, db: Db) => Promise<void> | void }): Promise<void> {
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const db = new Db(databaseUrl);
  await db.migrate(undefined, options.name);
  const app = createService({ ...options, db }, options.register);
  const port = Number(process.env.PORT ?? 3000);

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      app.close().finally(() => db.close().finally(() => process.exit(0)));
    });
  }

  await app.listen({ port, host: '0.0.0.0' });
  console.log(`${options.name} listening on :${port}`);
}
