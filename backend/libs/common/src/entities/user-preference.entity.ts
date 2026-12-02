import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('user_preferences')
export class UserPreference {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid', unique: true }) userId: string;
  @Column({ default: 18 }) ageMin: number;
  @Column({ default: 50 }) ageMax: number;
  @Column({ default: 50 }) maxDistanceKm: number;
  @Column({ default: 'opposite' }) showMe: string;
  @Column({ default: false }) showVerifiedOnly: boolean;
  @Column({ default: false }) showProfilesWithPhotosOnly: boolean;
  @Column({ default: false }) globalDiscovery: boolean;
  @Column({ type: 'decimal', precision: 10, scale: 7, nullable: true }) passportLatitude: number;
  @Column({ type: 'decimal', precision: 10, scale: 7, nullable: true }) passportLongitude: number;
  @Column({ default: false }) passportEnabled: boolean;
  @Column({ default: 'any' }) relationshipGoal: string;
  @Column({ type: 'int', nullable: true }) minHeight: number;
  @Column({ type: 'int', nullable: true }) maxHeight: number;
  @Column({ default: 'any' }) educationLevel: string;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}
