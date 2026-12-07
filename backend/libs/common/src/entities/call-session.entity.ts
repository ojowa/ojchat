import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('call_sessions')
@Index('IDX_call_sessions_callee_status_startedAt', ['calleeId', 'status', 'startedAt'])
@Index('IDX_call_sessions_caller_status_startedAt', ['callerId', 'status', 'startedAt'])
export class CallSession {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() callerId: string;
  @Column() calleeId: string;
  @Column() callType: string;
  @Column({ default: 'ringing' }) status: string;
  @Column({ nullable: true }) conversationId: string;
  @Column({ nullable: true }) connectedAt: Date;
  @Column({ nullable: true }) endedAt: Date;
  @Column({ nullable: true }) duration: number;
  @Column({ nullable: true }) endReason: string;
  @CreateDateColumn() startedAt: Date;
}
