import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Outbox } from '@app/common/entities';

/**
 * Data access for the outbox queue (audit §4.9).
 *
 * `enqueue` writes side-effect rows inside the swipe's own transaction so the
 * swipe and its side effects commit atomically. `drain` is called by the
 * background processor (see `MatchingService.drainOutbox` and
 * `OutboxCronService`), which owns the business logic for each event type so
 * this service stays free of circular dependencies.
 */
@Injectable()
export class OutboxService {
  private readonly logger = new Logger(OutboxService.name);

  constructor(@InjectRepository(Outbox) private outboxRepo: Repository<Outbox>) {}

  /** Persist one or more outbox rows. Use a transaction `manager` when the
   *  rows must commit atomically with the swipe (the normal case). */
  async enqueue(
    events: Array<{ event: string; payload: any; maxAttempts?: number }>,
    manager?: EntityManager,
  ): Promise<void> {
    if (events.length === 0) return;

    const repo: Repository<Outbox> = manager ? manager.getRepository(Outbox) : this.outboxRepo;
    const rows = events.map((e) =>
      repo.create({
        event: e.event,
        payload: e.payload,
        maxAttempts: e.maxAttempts ?? 5,
        status: 'pending',
      }),
    );
    await repo.save(rows);
  }

  /** Fetch the oldest pending rows, in insertion order. */
  async findPending(limit = 25): Promise<Outbox[]> {
    return this.outboxRepo.find({
      where: { status: 'pending' },
      order: { createdAt: 'ASC' },
      take: limit,
    });
  }

  /** Mark a row as processed. */
  async markProcessed(item: Outbox): Promise<void> {
    item.status = 'processed';
    item.processedAt = new Date();
    item.error = null;
    await this.outboxRepo.save(item);
  }

  /**
   * Record a failed attempt. When attempts reach maxAttempts the row is
   * marked `failed` (no further retries); otherwise it stays `pending`.
   */
  async markFailed(item: Outbox, error: unknown): Promise<void> {
    item.attempts = (item.attempts || 0) + 1;
    item.error = error instanceof Error ? error.message : String(error);
    item.status =
      item.attempts >= (item.maxAttempts || 5) ? 'failed' : 'pending';
    await this.outboxRepo.save(item);
    this.logger.warn(
      `Outbox item ${item.id} (${item.event}) attempt ${item.attempts} failed: ${item.error}`,
    );
  }
}
