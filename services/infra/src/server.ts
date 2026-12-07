import { runService } from '@sistema/service-kit';
import { registerRoutes } from './app';

async function main(): Promise<void> {
  await runService({
    name: 'infra',
    register: (app, db) => registerRoutes(app, db)
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
