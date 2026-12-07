import Redis from 'ioredis';

interface MemoryEntry {
  value: string;
  expiresAt: number;
}

export interface Cache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  close(): Promise<void>;
  readonly backend: 'redis' | 'memory';
}

export class MemoryCache implements Cache {
  readonly backend = 'memory' as const;
  private readonly store = new Map<string, MemoryEntry>();

  async get(key: string): Promise<string | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.store.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  async del(key: string): Promise<void> {
    this.store.delete(key);
  }

  async close(): Promise<void> {
    this.store.clear();
  }
}

export class RedisCache implements Cache {
  readonly backend = 'redis' as const;

  constructor(private readonly client: Redis) {}

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.client.set(key, value, 'EX', ttlSeconds);
  }

  async del(key: string): Promise<void> {
    await this.client.del(key);
  }

  async close(): Promise<void> {
    await this.client.quit().catch(() => undefined);
  }
}

export async function createCache(): Promise<Cache> {
  const url = process.env.REDIS_URL;
  if (!url) return new MemoryCache();
  try {
    const client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1, retryStrategy: () => null });
    await client.connect();
    return new RedisCache(client);
  } catch (err) {
    console.error('redis unavailable, falling back to in-memory cache', (err as Error).message);
    return new MemoryCache();
  }
}

export async function cachedJson<T>(cache: Cache, key: string, ttlSeconds: number, loader: () => Promise<T>): Promise<T> {
  const hit = await cache.get(key);
  if (hit) return JSON.parse(hit) as T;
  const value = await loader();
  await cache.set(key, JSON.stringify(value), ttlSeconds);
  return value;
}
