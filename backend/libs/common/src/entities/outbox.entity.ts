import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/**
 * Outbox queue for side effects that must not block the swipe request path
 * (audit §4.9).
 *
 * Every side effect of a swipe — Elo updates, behavior tracking, notifications,
 * match-created conversation setup, deck refills — is written to this table
 * *inside the same transaction as the swipe itself*. The swipe transaction
 * commits and the client gets an HTTP 200 immediately. A background drain
 * (`OutboxCronService`, or a fire-and-forget drain after each swipe) then
 * processes pending rows with retry.
 *
 * Rows are never deleted: they transition `pending → processed` or
 * `pending → failed` (after maxAttempts), which keeps an audit trail and makes
 * replay safe (all consumers are idempotent by design).
 */
@Entity('outbox')
@Index(['status', 'createdAt'])
export class Outbox {
  @PrimaryGeneratedColumn('uuid') id: string;

  /** Event name, e.g. `match.created`, `user.liked`, `notification.send`, `elo.update`, `deck.refill`. */
  @Column({ type: 'varchar', length: 100 }) event: string;

  /** Event payload (JSON). Viewer-relative scoring data is keyed by viewer id. */
  @Column('jsonb') payload: any;

  @Column({ type: 'varchar', length: 20, default: 'pending' }) status: 'pending' | 'processed' | 'failed';

  @Column({ type: 'int', default: 0 }) attempts: number;

  @Column({ type: 'int', default: 5, name: 'max_attempts' }) maxAttempts: number;

  @Column({ type: 'text', nullable: true }) error: string | null;

  @CreateDateColumn({ name: 'created_at' }) createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' }) updatedAt: Date;

  @Column({ type: 'timestamptz', nullable: true, name: 'processed_at' })
  processedAt: Date | null;
}
