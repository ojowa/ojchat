import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('passes')
@Index('IDX_passes_user_passed', ['userId', 'passedUserId'], { unique: true })
export class Pass {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid' }) userId: string;
  @Column({ type: 'uuid' }) passedUserId: string;
  @CreateDateColumn() createdAt: Date;
}
