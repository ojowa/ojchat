import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../../cache/redis.service';

/**
 * The cached compatibility data for one candidate, as seen by the owner of
 * the deck.
 *
 * `compatibility` is the CompatibilityEngine result and `overallScore` is the
 * blended score from MatchingEnhancementService. Both are *viewer relative*
 * (they compare the viewer with the candidate), which is why the payload
 * lives in a per-viewer hash and can never leak between users.
 */
export interface DeckPayload {
  compatibility?: unknown;
  overallScore?: number;
}

/** One page (or window) of a cached deck. */
export interface DeckPage {
  ids: string[];
  payloads: Map<string, DeckPayload>;
}

/**
 * The per-user candidate deck (audit B4 + §4.8).
 *
 * Storage:
 *   deck:{userId}          sorted set — member = candidate id, score = -seq
 *   deck:{userId}:payload  hash       — candidate id -> JSON compatibility data
 *
 * The sorted set gives the ordering for free (`ZREVRANGE` = best first) and
 * the hash carries the expensive pre-computed payload.
 *
 * ## Ordering
 *
 * The score is `-seq`, where `seq` is a globally unique, monotonically
 * increasing number handed out by `ojchat:deck:seq`. It is deliberately NOT
 * the candidate's rank or the deck's current size: the deck shrinks every
 * time a candidate is swiped or blocked, and a size-derived score would then
 * collide with the score of an entry that is still in the deck, silently
 * reordering it. A global sequence is stable under removals — new entries
 * always land at the end, and the relative order of the survivors never
 * changes.
 *
 * ## The cache is only ever a hint
 *
 * Every candidate served from the deck is re-validated against the database
 * before it is returned (the stale-queue guard in MatchingService), so a
 * block, a like, a deactivation or a changed preference takes effect
 * immediately even if the invalidation event was missed. The invalidation
 * events exist to keep the deck small and fresh; the guard is what makes the
 * result correct.
 */
@Injectable()
export class DeckCacheService {
  private readonly logger = new Logger(DeckCacheService.name);

  /** How long a filled deck stays valid before it is refilled. */
  static readonly TTL_SECONDS = 15 * 60;

  /** How many candidates a deck holds. */
  static readonly DECK_SIZE = 100;

  /**
   * How many extra candidates are read beyond the requested page.
   *
   * The stale-queue guard can drop candidates that are no longer visible
   * (blocked, swiped, deactivated). Reading a few extra lets the page be
   * topped up from the deck itself instead of coming back short.
   */
  static readonly STALE_BUFFER = 10;

  /** Global sequence counter — see the class comment. */
  private static readonly SEQ_KEY = 'ojchat:deck:seq';

  constructor(private readonly redis: RedisService) {}

  /** True when a Redis URL is configured. */
  get enabled(): boolean {
    return this.redis.configured;
  }

  private deckKey(userId: string): string {
    return `deck:${userId}`;
  }

  private payloadKey(userId: string): string {
    return `deck:${userId}:payload`;
  }

  /**
   * Read a window of the deck.
   *
   * Returns an empty window when the cache is disabled, the deck is missing,
   * or the requested offset is past the end of the deck — the caller then
   * falls back to the database.
   */
  async getWindow(userId: string, offset: number, count: number): Promise<DeckPage> {
    if (!this.enabled || count <= 0) return { ids: [], payloads: new Map() };

    const ids = await this.redis.zrevrange(this.deckKey(userId), offset, offset + count - 1);
    if (ids.length === 0) return { ids: [], payloads: new Map() };

    const payloads = await this.readPayloads(userId, ids);
    return { ids, payloads };
  }

  /** Read the cached payloads for the given candidate ids. */
  async readPayloads(userId: string, ids: string[]): Promise<Map<string, DeckPayload>> {
    const payloads = new Map<string, DeckPayload>();
    if (!this.enabled || ids.length === 0) return payloads;

    const raw = await this.redis.hmget(this.payloadKey(userId), ids);
    ids.forEach((id, index) => {
      const value = raw[index];
      if (!value) return;
      try {
        payloads.set(id, JSON.parse(value) as DeckPayload);
      } catch {
        // A corrupt payload is not worth failing the request over — the
        // caller recomputes the score for that candidate.
      }
    });
    return payloads;
  }

  /**
   * Replace the deck with a freshly filled one.
   *
   * The candidates are appended in the order they were fetched, which is the
   * same deterministic order the database returned them in, so the deck
   * reproduces the database's ordering exactly.
   *
   * The cached payloads of the candidates that survive are KEPT — a refill
   * must not throw away work that is still valid. Only the payloads of the
   * candidates that are no longer in the deck are dropped.
   */
  async replaceDeck(userId: string, ids: string[]): Promise<void> {
    if (!this.enabled) return;

    const previous = await this.getAllIds(userId);
    const keep = new Set(ids);
    const dropped = previous.filter((id) => !keep.has(id));
    if (dropped.length > 0) {
      await this.redis.hdel(this.payloadKey(userId), ...dropped);
    }

    await this.redis.del(this.deckKey(userId));
    await this.append(userId, ids);
  }

  /** Append candidates to the end of the deck. */
  async append(userId: string, ids: string[]): Promise<void> {
    if (!this.enabled || ids.length === 0) return;

    const seq = await this.redis.incr(DeckCacheService.SEQ_KEY, ids.length);
    if (!seq) return; // Redis unavailable — the deck simply stays as it is.

    // `incrby` returns the value AFTER the increment, so the first id gets
    // `seq - ids.length + 1`.
    const first = seq - ids.length + 1;
    await this.redis.zaddMany(
      this.deckKey(userId),
      ids.map((id, index) => ({ score: -(first + index), member: id })),
    );

    await this.redis.expire(this.deckKey(userId), DeckCacheService.TTL_SECONDS);
    await this.redis.expire(this.payloadKey(userId), DeckCacheService.TTL_SECONDS);
  }

  /** Store the compatibility payloads for the given candidates. */
  async setPayloads(userId: string, payloads: Map<string, DeckPayload>): Promise<void> {
    if (!this.enabled || payloads.size === 0) return;

    await this.redis.hsetMany(
      this.payloadKey(userId),
      [...payloads.entries()].map(([field, value]) => ({
        field,
        value: JSON.stringify(value),
      })),
    );
    await this.redis.expire(this.payloadKey(userId), DeckCacheService.TTL_SECONDS);
  }

  /**
   * Drop one candidate from a deck.
   *
   * Used when the viewer swipes somebody (they are no longer a candidate)
   * and when a block is created (both directions).
   */
  async removeCandidate(userId: string, candidateId: string): Promise<void> {
    await this.removeCandidates(userId, [candidateId]);
  }

  /** Drop several candidates from a deck. */
  async removeCandidates(userId: string, candidateIds: string[]): Promise<void> {
    if (!this.enabled || candidateIds.length === 0) return;
    await this.redis.zrem(this.deckKey(userId), ...candidateIds);
    await this.redis.hdel(this.payloadKey(userId), ...candidateIds);
  }

  /** Every candidate currently in the deck (oldest first). */
  async getAllIds(userId: string): Promise<string[]> {
    if (!this.enabled) return [];
    // -1 means "up to the last element" in Redis' ZREVRANGE.
    return this.redis.zrevrange(this.deckKey(userId), 0, -1);
  }

  /** Invalidate a pair in both directions (block, unmatch, delete). */
  async invalidatePair(aId: string, bId: string): Promise<void> {
    if (!this.enabled) return;
    await this.removeCandidate(aId, bId);
    await this.removeCandidate(bId, aId);
  }

  /** Drop the whole deck (profile change, account deletion). */
  async invalidate(userId: string): Promise<void> {
    if (!this.enabled) return;
    await this.redis.del(this.deckKey(userId), this.payloadKey(userId));
  }
}
