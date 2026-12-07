import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';

export interface QueryRow {
  [column: string]: unknown;
}

export class Db {
  readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl, max: 10 });
  }

  async migrate(migrationsDir: string = join(process.cwd(), 'migrations'), namespace = 'default'): Promise<void> {
    if (!existsSync(migrationsDir)) return;
    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock(913733001)');
      await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
      const applied = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
      const appliedNames = new Set(applied.rows.map((r) => r.name));
      const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
      for (const file of files) {
        const qualified = `${namespace}/${file}`;
        if (appliedNames.has(qualified)) continue;
        const sql = readFileSync(join(migrationsDir, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [qualified]);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock(913733001)').catch(() => undefined);
      client.release();
    }
  }

  async query<T = QueryRow>(text: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.pool.query(text, params as never[]);
    return result.rows as T[];
  }

  async queryOne<T = QueryRow>(text: string, params: unknown[] = []): Promise<T | null> {
    const rows = await this.query<T>(text, params);
    return rows[0] ?? null;
  }

  async transaction<T>(fn: (tx: Pick<Db, 'query' | 'queryOne'>) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const tx = {
      query: async <U = QueryRow>(text: string, params: unknown[] = []): Promise<U[]> => {
        const result = await client.query(text, params as never[]);
        return result.rows as U[];
      },
      queryOne: async <U = QueryRow>(text: string, params: unknown[] = []): Promise<U | null> => {
        const result = await client.query(text, params as never[]);
        return (result.rows[0] as U) ?? null;
      }
    };
    try {
      await client.query('BEGIN');
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export function cast<T>(rows: QueryRow[]): T[] {
  return rows as unknown as T[];
}
