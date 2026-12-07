import type { FastifyInstance } from 'fastify';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export interface Metrics {
  registry: Registry;
  httpRequests: Counter<string>;
  httpRequestDuration: Histogram<string>;
  register(app: FastifyInstance): void;
}

export function createMetrics(service: string): Metrics {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry });

  const httpRequests = new Counter({
    name: 'http_requests_total',
    help: 'Total HTTP requests',
    labelNames: ['method', 'route', 'status'] as const,
    registers: [registry]
  });
  const httpRequestDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route'] as const,
    buckets: [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
    registers: [registry]
  });

  return {
    registry,
    httpRequests,
    httpRequestDuration,
    register(app) {
      app.get('/metrics', async (_request, reply) => {
        reply.header('content-type', registry.contentType);
        return registry.metrics();
      });
      app.addHook('onRequest', async (request) => {
        (request as unknown as { _startedAtMs?: bigint })._startedAtMs = process.hrtime.bigint();
      });
      app.addHook('onResponse', async (request, reply) => {
        const started = (request as unknown as { _startedAtMs?: bigint })._startedAtMs;
        const route = request.routeOptions?.url ?? 'unmatched';
        httpRequests.inc({ method: request.method, route, status: String(reply.statusCode) });
        if (typeof started === 'bigint') {
          httpRequestDuration.observe({ method: request.method, route }, Number(process.hrtime.bigint() - started) / 1e9);
        }
      });
    }
  };
}
