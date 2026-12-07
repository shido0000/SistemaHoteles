import { createCache, PmsClient, runService } from '@sistema/service-kit';
import { registerRoutes } from './app';

async function main(): Promise<void> {
  const pms = new PmsClient({
    baseUrl: process.env.PMS_BASE_URL ?? 'http://localhost:3001',
    apiKey: process.env.PMS_API_KEY
  });
  const cache = await createCache();
  const revenue = new PmsClient({
    baseUrl: process.env.REVENUE_BASE_URL ?? 'http://localhost:3004',
    apiKey: process.env.REVENUE_API_KEY
  });

  await runService({
    name: 'bi',
    apiKey: process.env.BI_API_KEY,
    register: (app) => registerRoutes(app, pms, cache, revenue)
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
