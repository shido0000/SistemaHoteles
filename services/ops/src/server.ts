import { OutboxPoller, PmsClient, runService } from '@sistema/service-kit';
import { createOpsEventHandlers, registerRoutes } from './app';

async function main(): Promise<void> {
  const pms = new PmsClient({
    baseUrl: process.env.PMS_BASE_URL ?? 'http://localhost:3001',
    apiKey: process.env.PMS_API_KEY
  });

  let poller: OutboxPoller | null = null;

  await runService({
    name: 'ops',
    register: async (app, db) => {
      poller = new OutboxPoller(pms, createOpsEventHandlers(db, pms));
      await registerRoutes(app, db, pms, poller);
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
