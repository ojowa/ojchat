import { DeckCacheService } from './deck-cache.service';

/**
 * An in-memory stand-in for the Redis wrapper.
 *
 * It implements exactly the surface the deck cache uses, with the same
 * semantics, so the cache logic can be tested without a Redis server.
 */
class FakeRedis {
  configured = true;
  zsets = new Map<string, Map<string, number>>();
  hashes = new Map<string, Map<string, string>>();
  ttls = new Map<string, number>();
  seq = 0;

  async zrevrange(key: string, start: number, stop: number): Promise<string[]> {
    const set = this.zsets.get(key);
    if (!set) return [];
    // Highest score first, like ZREVRANGE.
    const members = [...set.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
    const end = stop === -1 ? members.length : stop + 1;
    return members.slice(start, end);
  }

  async zaddMany(
    key: string,
    entries: Array<{ score: number; member: string }>,
  ): Promise<void> {
    const set = this.zsets.get(key) ?? new Map<string, number>();
    for (const e of entries) set.set(e.member, e.score);
    this.zsets.set(key, set);
  }

  async zrem(key: string, ...members: string[]): Promise<void> {
    const set = this.zsets.get(key);
    if (!set) return;
    for (const m of members) set.delete(m);
  }

  async hsetMany(key: string, entries: Array<{ field: string; value: string }>): Promise<void> {
    const hash = this.hashes.get(key) ?? new Map<string, string>();
    for (const e of entries) hash.set(e.field, e.value);
    this.hashes.set(key, hash);
  }

  async hmget(key: string, fields: string[]): Promise<(string | null)[]> {
    const hash = this.hashes.get(key);
    return fields.map((f) => hash?.get(f) ?? null);
  }

  async hdel(key: string, ...fields: string[]): Promise<void> {
    const hash = this.hashes.get(key);
    if (!hash) return;
    for (const f of fields) hash.delete(f);
  }

  async expire(key: string, seconds: number): Promise<void> {
    this.ttls.set(key, seconds);
  }

  async del(...keys: string[]): Promise<void> {
    for (const k of keys) {
      this.zsets.delete(k);
      this.hashes.delete(k);
    }
  }

  async incr(_key: string, by = 1): Promise<number> {
    this.seq += by;
    return this.seq;
  }
}

const makeCache = (redis: FakeRedis) => new DeckCacheService(redis as any);

const VIEWER = '11111111-1111-1111-1111-111111111111';

describe('DeckCacheService (audit B4 + §4.8)', () => {
  let redis: FakeRedis;
  let cache: DeckCacheService;

  beforeEach(() => {
    redis = new FakeRedis();
    cache = makeCache(redis);
  });

  describe('without Redis configured', () => {
    beforeEach(() => {
      redis.configured = false;
    });

    it('reports itself as disabled', () => {
      expect(cache.enabled).toBe(false);
    });

    it('never throws and never touches Redis', async () => {
      // Every call must be a safe no-op: a missing cache must never take the
      // feed down.
      await expect(cache.replaceDeck(VIEWER, ['a', 'b'])).resolves.toBeUndefined();
      await expect(cache.append(VIEWER, ['a'])).resolves.toBeUndefined();
      await expect(
        cache.setPayloads(VIEWER, new Map([['a', { overallScore: 1 }]])),
      ).resolves.toBeUndefined();
      await expect(cache.removeCandidate(VIEWER, 'a')).resolves.toBeUndefined();
      await expect(cache.removeCandidates(VIEWER, ['a'])).resolves.toBeUndefined();
      await expect(cache.invalidatePair(VIEWER, 'b')).resolves.toBeUndefined();
      await expect(cache.invalidate(VIEWER)).resolves.toBeUndefined();

      const page = await cache.getWindow(VIEWER, 0, 20);
      expect(page.ids).toEqual([]);
      expect(page.payloads.size).toBe(0);

      expect(redis.zsets.size).toBe(0);
      expect(redis.hashes.size).toBe(0);
    });
  });

  describe('with Redis configured', () => {
    it('stores the candidates in the order they were fetched', async () => {
      await cache.replaceDeck(VIEWER, ['a', 'b', 'c']);

      const page = await cache.getWindow(VIEWER, 0, 10);
      expect(page.ids).toEqual(['a', 'b', 'c']);
    });

    it('returns the requested page of the deck', async () => {
      await cache.replaceDeck(VIEWER, ['a', 'b', 'c', 'd', 'e']);

      const page2 = await cache.getWindow(VIEWER, 2, 2);
      expect(page2.ids).toEqual(['c', 'd']);
    });

    it('returns an empty page when the offset is past the end of the deck', async () => {
      await cache.replaceDeck(VIEWER, ['a', 'b']);

      const page = await cache.getWindow(VIEWER, 5, 20);
      expect(page.ids).toEqual([]);
    });

    it('caches the compatibility payload per candidate', async () => {
      await cache.replaceDeck(VIEWER, ['a', 'b']);
      await cache.setPayloads(
        VIEWER,
        new Map([['a', { compatibility: { overallScore: 0.75 }, overallScore: 0.8 }]]),
      );

      const page = await cache.getWindow(VIEWER, 0, 10);
      expect(page.payloads.get('a')).toEqual({
        compatibility: { overallScore: 0.75 },
        overallScore: 0.8,
      });
      // A candidate without a payload is simply absent — the caller scores it.
      expect(page.payloads.has('b')).toBe(false);
    });

    it('ignores a corrupt payload instead of failing the request', async () => {
      await cache.replaceDeck(VIEWER, ['a']);
      await redis.hsetMany('deck:11111111-1111-1111-1111-111111111111:payload', [
        { field: 'a', value: '{not json' },
      ]);

      const page = await cache.getWindow(VIEWER, 0, 10);
      expect(page.ids).toEqual(['a']);
      expect(page.payloads.has('a')).toBe(false);
    });

    it('drops a swiped candidate from the deck and its payload', async () => {
      await cache.replaceDeck(VIEWER, ['a', 'b', 'c']);
      await cache.setPayloads(VIEWER, new Map([['a', { overallScore: 1 }]]));

      await cache.removeCandidate(VIEWER, 'a');

      const page = await cache.getWindow(VIEWER, 0, 10);
      expect(page.ids).toEqual(['b', 'c']);
      expect(page.payloads.has('a')).toBe(false);
    });

    it('invalidates both directions of a pair', async () => {
      const other = '22222222-2222-2222-2222-222222222222';
      await cache.replaceDeck(VIEWER, ['x', other]);
      await cache.replaceDeck(other, [VIEWER, 'y']);

      await cache.invalidatePair(VIEWER, other);

      expect((await cache.getWindow(VIEWER, 0, 10)).ids).toEqual(['x']);
      expect((await cache.getWindow(other, 0, 10)).ids).toEqual(['y']);
    });

    it('drops the whole deck on invalidation', async () => {
      await cache.replaceDeck(VIEWER, ['a', 'b']);
      await cache.setPayloads(VIEWER, new Map([['a', { overallScore: 1 }]]));

      await cache.invalidate(VIEWER);

      expect((await cache.getWindow(VIEWER, 0, 10)).ids).toEqual([]);
      // Both the deck and its payload hash are gone.
      expect(redis.zsets.has('deck:11111111-1111-1111-1111-111111111111')).toBe(false);
      expect(redis.hashes.has('deck:11111111-1111-1111-1111-111111111111:payload')).toBe(false);
    });

    it('keeps the relative order of the survivors when a candidate is removed', async () => {
      // The score is a global sequence, not the deck size — removing an entry
      // must never reorder the ones that are left.
      await cache.replaceDeck(VIEWER, ['a', 'b', 'c', 'd']);
      await cache.removeCandidate(VIEWER, 'b');
      await cache.append(VIEWER, ['e']);

      expect((await cache.getWindow(VIEWER, 0, 10)).ids).toEqual(['a', 'c', 'd', 'e']);
    });

    it('preserves the payloads of the candidates that survive a refill', async () => {
      await cache.replaceDeck(VIEWER, ['a', 'b']);
      await cache.setPayloads(VIEWER, new Map([['a', { overallScore: 1 }]]));

      await cache.replaceDeck(VIEWER, ['a', 'c']);

      const page = await cache.getWindow(VIEWER, 0, 10);
      expect(page.ids).toEqual(['a', 'c']);
      // 'a' is still cached, 'b' is gone from the deck and its payload is
      // dropped so it cannot come back as a ghost.
      expect(page.payloads.get('a')).toEqual({ overallScore: 1 });
      expect(page.payloads.has('b')).toBe(false);
    });

    it('sets a TTL on the deck so it cannot go stale forever', async () => {
      await cache.replaceDeck(VIEWER, ['a']);

      expect(redis.ttls.get('deck:11111111-1111-1111-1111-111111111111')).toBe(
        DeckCacheService.TTL_SECONDS,
      );
      expect(redis.ttls.get('deck:11111111-1111-1111-1111-111111111111:payload')).toBe(
        DeckCacheService.TTL_SECONDS,
      );
    });

    it('lists every candidate in the deck', async () => {
      await cache.replaceDeck(VIEWER, ['a', 'b', 'c']);
      expect(await cache.getAllIds(VIEWER)).toEqual(['a', 'b', 'c']);
    });
  });
});
