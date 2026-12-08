import Fastify, { type FastifyInstance } from 'fastify';
import { AppError } from '@sistema/shared';
import type { Db } from './db';
import { registerCatalogRoutes } from './routes/catalog';
import { registerReservationRoutes } from './routes/reservations';
import { registerAvailabilityRoutes } from './routes/availability';
import { registerOnboardingRoutes, linkParty } from './routes/onboarding';
import { registerNightAuditRoutes } from './routes/nightaudit';
import { registerPlanningRoutes } from './routes/planning';
import { registerGroupRoutes } from './routes/groups';
import { registerCorporateRoutes } from './routes/corporate';
import { registerFrontOfficeRoutes } from './routes/frontoffice';
import { registerRestrictionRoutes } from './routes/restrictions';

export function buildApp(db: Db, options: { apiKey?: string } = {}): FastifyInstance {
  const app = Fastify({ logger: false });

  app.addContentTypeParser('text/csv', { parseAs: 'string' }, (_request, body, done) => {
    done(null, body);
  });

  app.addHook('onRequest', async (request, reply) => {
    if (request.url === '/healthz') return;
    if (!options.apiKey) return;
    const provided = request.headers['x-api-key'];
    if (provided !== options.apiKey) {
      await reply.code(401).send({ error: 'unauthorized', message: 'invalid or missing x-api-key' });
    }
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({ error: error.code, message: error.message });
    }
    if ((error as { validation?: unknown }).validation) {
      return reply.code(400).send({ error: 'validation_error', message: error.message });
    }
    if ((error as { name?: string }).name === 'ZodError') {
      return reply.code(400).send({
        error: 'validation_error',
        message: (error as { message: string }).message
      });
    }
    request.log.error(error);
    return reply.code(500).send({ error: 'internal_error', message: 'unexpected server error' });
  });

  registerCatalogRoutes(app, db);
  registerReservationRoutes(app, db);
  registerAvailabilityRoutes(app, db);
  registerOnboardingRoutes(app, db);
  registerNightAuditRoutes(app, db);
  registerPlanningRoutes(app, db);
  registerGroupRoutes(app, db);
  registerCorporateRoutes(app, db);
  registerFrontOfficeRoutes(app, db);
  registerRestrictionRoutes(app, db);

  return app;
}
