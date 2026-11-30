import { Global, Injectable, Logger, Module, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';

/**
 * Thin Redis wrapper used by the deck cache (audit B4).
 *
 * Redis is OPTIONAL. When `REDIS_URL` is not set — or the instance is
 * unreachable — every method degrades to a safe no-op and the application
 * falls back to reading straight from Postgres. A cache outage must never
 * take the feed down.
 *
 * The client is created lazily (`lazyConnect`) so a cold serverless start
 * does not open a socket that may never be used, and `maxRetriesPerRequest`
 * is deliberately low so a dead cache fails fast instead of stalling the
 * request that was only trying to read from it.
 */
@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | null = null;

  /** True when a Redis URL was configured (not a guarantee it is reachable). */
  readonly configured: boolean;

  constructor() {
    const url = process.env.REDIS_URL;
    this.configured = !!url || !!process.env.REDIS_HOST;

    if (!this.configured) {
      this.logger.warn(
        'REDIS_URL not set — caching is disabled; every request reads from the database',
      );
      return;
    }

    // A single URL is the simplest form and the one every managed provider
    // (Upstash, Redis Cloud, ...) hands out. The discrete host/port form is
    // supported as well, for a self-hosted Redis.
    const options = {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      connectTimeout: 5000,
      // Back off gently; a dead cache should not be hammered.
      retryStrategy: (times: number) => Math.min(times * 250, 3000),
    };

    this.client = url
      ? new Redis(url, options)
      : new Redis({
          host: process.env.REDIS_HOST,
          port: Number(process.env.REDIS_PORT ?? 6379),
          password: process.env.REDIS_PASSWORD || undefined,
          db: Number(process.env.REDIS_DB ?? 0),
          ...options,
        });

    this.client.on('error', (err: Error) => {
      this.logger.warn(`Redis unavailable: ${err.message}`);
    });
  }

  /** Sorted-set members, highest score first. */
  async zrevrange(key: string, start: number, stop: number): Promise<string[]> {
    return this.safe<string[]>([], async () => {
      const client = await this.connect();
      if (!client) return [];
      return client.zrevrange(key, start, stop);
    });
  }

  /** Add (or update) a member with a score. */
  async zadd(key: string, score: number, member: string): Promise<void> {
    await this.safe<void>(undefined, async () => {
      const client = await this.connect();
      if (!client) return;
      await client.zadd(key, score, member);
    });
  }

  /** Add many members with their scores in one round trip. */
  async zaddMany(
    key: string,
    entries: Array<{ score: number; member: string }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    await this.safe<void>(undefined, async () => {
      const client = await this.connect();
      if (!client) return;
      const pipeline = client.pipeline();
      for (const entry of entries) pipeline.zadd(key, entry.score, entry.member);
      await pipeline.exec();
    });
  }

  /** Remove members from a sorted set. */
  async zrem(key: string, ...members: string[]): Promise<void> {
    if (members.length === 0) return;
    await this.safe<void>(undefined, async () => {
      const client = await this.connect();
      if (!client) return;
      await client.zrem(key, ...members);
    });
  }

  /** Set a hash field. */
  async hset(key: string, field: string, value: string): Promise<void> {
    await this.safe<void>(undefined, async () => {
      const client = await this.connect();
      if (!client) return;
      await client.hset(key, field, value);
    });
  }

  /** Set many hash fields in one round trip. */
  async hsetMany(key: string, entries: Array<{ field: string; value: string }>): Promise<void> {
    if (entries.length === 0) return;
    await this.safe<void>(undefined, async () => {
      const client = await this.connect();
      if (!client) return;
      const args: string[] = [];
      for (const entry of entries) args.push(entry.field, entry.value);
      await client.hset(key, ...args);
    });
  }

  /** Read hash fields (null for missing fields). */
  async hmget(key: string, fields: string[]): Promise<(string | null)[]> {
    if (fields.length === 0) return [];
    return this.safe<(string | null)[]>([], async () => {
      const client = await this.connect();
      if (!client) return [];
      return client.hmget(key, ...fields);
    });
  }

  /** Delete hash fields. */
  async hdel(key: string, ...fields: string[]): Promise<void> {
    if (fields.length === 0) return;
    await this.safe<void>(undefined, async () => {
      const client = await this.connect();
      if (!client) return;
      await client.hdel(key, ...fields);
    });
  }

  /** Set a TTL on a key (seconds). */
  async expire(key: string, seconds: number): Promise<void> {
    await this.safe<void>(undefined, async () => {
      const client = await this.connect();
      if (!client) return;
      await client.expire(key, seconds);
    });
  }

  /** Delete keys. */
  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.safe<void>(undefined, async () => {
      const client = await this.connect();
      if (!client) return;
      await client.del(...keys);
    });
  }

  /** Round-trip check — used by the health endpoint and the tests. */
  async ping(): Promise<boolean> {
    return this.safe<boolean>(false, async () => {
      const client = await this.connect();
      if (!client) return false;
      return (await client.ping()) === 'PONG';
    });
  }

  /**
   * Increment a counter and return the new value.
   *
   * Used to hand out a globally unique, monotonically increasing sequence
   * number per deck entry, so the deck order never depends on the current
   * size of the deck (which shrinks every time a candidate is removed).
   */
  async incr(key: string, by = 1): Promise<number> {
    return this.safe<number>(0, async () => {
      const client = await this.connect();
      if (!client) return 0;
      return client.incrby(key, by);
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }

  private async connect(): Promise<Redis | null> {
    if (!this.client) return null;
    try {
      if (this.client.status === 'wait') await this.client.connect();
      return this.client.status === 'ready' ? this.client : null;
    } catch {
      return null;
    }
  }

  /** Run a Redis command, swallowing every failure. */
  private async safe<T>(fallback: T, fn: () => Promise<T>): Promise<T> {
    if (!this.client) return fallback;
    try {
      return await fn();
    } catch (err: any) {
      this.logger.warn(`Redis command failed (${err?.message ?? 'unknown error'}) — using fallback`);
      return fallback;
    }
  }
}

/**
 * Global so the deck cache (matching) and the block/unmatch invalidation
 * (users, matching) can share one client.
 */
@Global()
@Module({
  providers: [RedisService],
  exports: [RedisService],
})
export class CacheModule {}
