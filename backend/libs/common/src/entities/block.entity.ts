import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('blocks')
@Index('IDX_blocks_users', ['blockerId', 'blockedId'], { unique: true })
export class Block {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid' }) blockerId: string;
  @Column({ type: 'uuid' }) blockedId: string;
  @Column({ nullable: true }) reason: string;
  @CreateDateColumn() createdAt: Date;
}
