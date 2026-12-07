import { OutboxPoller, PmsClient, runService } from '@sistema/service-kit';
import { createHubEventHandlers, registerRoutes } from './app';

async function main(): Promise<void> {
  const pms = new PmsClient({
    baseUrl: process.env.PMS_BASE_URL ?? 'http://localhost:3001',
    apiKey: process.env.PMS_API_KEY
  });

  await runService({
    name: 'hub',
    register: async (app, db) => {
      const handlers = createHubEventHandlers(db);
      const poller = new OutboxPoller(pms, handlers);
      await registerRoutes(app, db, poller);
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
