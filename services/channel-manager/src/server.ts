import { buildApp } from './app';
import { PmsClient } from './pmsClient';

async function main(): Promise<void> {
  const pmsBaseUrl = process.env.PMS_BASE_URL ?? 'http://localhost:3001';
  const pmsApiKey = process.env.PMS_API_KEY;
  const port = Number(process.env.PORT ?? 3003);

  const app = buildApp(new PmsClient({ baseUrl: pmsBaseUrl, apiKey: pmsApiKey }));

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      app.close().finally(() => process.exit(0));
    });
  }

  await app.listen({ port, host: '0.0.0.0' });
  console.log(`channel-manager listening on :${port} (PMS: ${pmsBaseUrl})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
