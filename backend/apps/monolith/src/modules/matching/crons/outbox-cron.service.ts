import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { MatchingService } from '../matching.service';

/**
 * Background drain of the outbox queue (audit §4.9).
 *
 * Runs on a schedule whenever the Nest process is alive. Each drain asks
 * `MatchingService` to replay up to 25 pending outbox rows — Elo updates,
 * behavior tracking, notifications, match setup, deck refills — with retry.
 *
 * On serverless platforms the cron only fires while an instance is warm, so
 * pending rows are also drained on a best-effort basis after each swipe
 * request (`MatchingService.like/pass/superlike` call `void drainOutbox()`).
 * Any row that misses both drains survives in `pending` and is picked up by
 * the next drain. Nothing is ever lost.
 */
@Injectable()
export class OutboxCronService {
  private readonly logger = new Logger(OutboxCronService.name);

  constructor(private readonly matchingService: MatchingService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async drainOutbox() {
    try {
      await this.matchingService.drainOutbox(25);
    } catch (err) {
      this.logger.error('Outbox drain failed', err);
    }
  }
}
