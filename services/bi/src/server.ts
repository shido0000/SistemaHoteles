import { createCache, PmsClient, runService } from '@sistema/service-kit';
import { registerRoutes } from './app';

async function main(): Promise<void> {
  const pms = new PmsClient({
    baseUrl: process.env.PMS_BASE_URL ?? 'http://localhost:3001',
    apiKey: process.env.PMS_API_KEY
  });
  const cache = await createCache();

  await runService({
    name: 'bi',
    apiKey: process.env.BI_API_KEY,
    register: (app) => registerRoutes(app, pms, cache)
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
