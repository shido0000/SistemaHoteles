import { PmsClient, runService } from '@sistema/service-kit';
import { registerRoutes } from './app';

async function main(): Promise<void> {
  const pms = new PmsClient({
    baseUrl: process.env.PMS_BASE_URL ?? 'http://localhost:3001',
    apiKey: process.env.PMS_API_KEY
  });
  const paymentsBaseUrl = process.env.PAYMENTS_BASE_URL;

  await runService({
    name: 'checkin',
    register: (app, db) => registerRoutes(app, db, pms, paymentsBaseUrl)
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
