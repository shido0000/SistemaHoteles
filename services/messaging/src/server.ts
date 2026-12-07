import { OutboxPoller, PmsClient, runService } from '@sistema/service-kit';
import { createMessagingEventHandlers, registerRoutes } from './app';

async function main(): Promise<void> {
  const pms = new PmsClient({
    baseUrl: process.env.PMS_BASE_URL ?? 'http://localhost:3001',
    apiKey: process.env.PMS_API_KEY
  });

  await runService({
    name: 'messaging',
    register: async (app, db) => {
      const poller = new OutboxPoller(pms, createMessagingEventHandlers(db, pms));
      await registerRoutes(app, db, pms, poller);
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
