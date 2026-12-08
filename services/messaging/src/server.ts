import { OutboxPoller, PmsClient, runService } from '@sistema/service-kit';
import { createMessagingEventHandlers, registerRoutes, runScheduledReports } from './app';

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
      const timer = setInterval(() => {
        runScheduledReports(db, pms)
          .then((sent) => {
            if (sent > 0) console.log(`[messaging] scheduled reports sent: ${sent}`);
          })
          .catch((err) => console.error('[messaging] scheduled reports failed', err));
      }, 60_000);
      timer.unref();
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
