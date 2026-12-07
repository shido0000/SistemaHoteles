import { runService } from '@sistema/service-kit';
import { registerRoutes, serviceRoutes } from './app';

async function main(): Promise<void> {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    console.error('JWT_SECRET is required');
    process.exit(1);
  }

  await runService({
    name: 'gateway',
    apiKey: process.env.GATEWAY_API_KEY,
    register: async (app, db) => {
      await registerRoutes(app, db, { jwtSecret, routes: serviceRoutes() });
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
