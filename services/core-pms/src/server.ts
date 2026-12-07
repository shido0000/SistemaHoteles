import { buildApp } from './app';
import { Db } from './db';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const port = Number(process.env.PORT ?? 3001);
  const apiKey = process.env.PMS_API_KEY;

  const db = new Db(databaseUrl);
  await db.migrate();
  const app = buildApp(db, { apiKey });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      app.close().finally(() => db.close().finally(() => process.exit(0)));
    });
  }

  await app.listen({ port, host: '0.0.0.0' });
  console.log(`core-pms listening on :${port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
