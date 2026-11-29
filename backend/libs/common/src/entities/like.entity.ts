import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('likes')
@Index('IDX_likes_user_liked', ['userId', 'likedUserId'], { unique: true })
export class Like {
  @PrimaryGeneratedColumn('uuid') id: string;
  // uuid (not varchar) so these columns can be compared directly with
  // users.id — see migrations/1795760000000-AlignSwipeIdTypesToUuid.ts.
  @Column({ type: 'uuid' }) userId: string;
  @Column({ type: 'uuid' }) likedUserId: string;
  @Column({ default: false }) isSuperLike: boolean;
  @CreateDateColumn() createdAt: Date;
}
