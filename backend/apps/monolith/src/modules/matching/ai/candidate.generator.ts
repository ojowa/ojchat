import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import {
  User,
  Profile,
  UserPreference,
  Photo,
  ProfileInterest,
  Interest,
} from '@app/common/entities';

export interface CandidateProfile {
  userId: string;
  fullName: string;
  age: number;
  gender: string;
  bio: string;
  jobTitle: string;
  city: string;
  distanceKm: number;
  verified: boolean;
  completionPercentage: number;
  photos: { url: string; isPrimary: boolean }[];
  interests: string[];
  relationshipGoal: string;
}

@Injectable()
export class CandidateGenerator {
  constructor(
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(Profile) private profileRepo: Repository<Profile>,
    @InjectRepository(UserPreference) private prefRepo: Repository<UserPreference>,
    @InjectRepository(Photo) private photoRepo: Repository<Photo>,
    @InjectRepository(ProfileInterest) private profileInterestRepo: Repository<ProfileInterest>,
    @InjectRepository(Interest) private interestRepo: Repository<Interest>,
  ) {}

  async generate(userId: string, limit = 200): Promise<CandidateProfile[]> {
    const prefs = await this.prefRepo.findOne({ where: { userId } });
    if (!prefs) return [];

    const userProfile = await this.profileRepo.findOne({ where: { userId } });
    const userLat = userProfile?.latitude;
    const userLon = userProfile?.longitude;

    // ---------------------------------------------------------------------
    // Exclusion sets (audit B1 + B2)
    //
    // These used to be four unbounded queries (`take: 10000` is a cap, not a
    // bound) whose results were filtered in JS *after* the LIMIT had already
    // been applied — so the page could come back short even when plenty of
    // eligible candidates existed. They are now indexed NOT EXISTS anti-
    // joins, so the database excludes them before the limit is taken.
    // ---------------------------------------------------------------------
    const genderFilter = this.resolveGenderFilter(prefs.showMe);

    // C2: Replace innerJoin with subquery since Profile.userId is a plain column, not a relation
    const candidates = await this.profileRepo
      .createQueryBuilder('p')
      .where('p."userId" != :userId', { userId })
      .andWhere('p."isActive" = true')
      .andWhere('p."userId" IN (SELECT u.id FROM users u WHERE u.status = :status)', {
        status: 'active',
      })
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM "likes" l WHERE l."userId" = :userId AND l."likedUserId" = p."userId")',
        { userId },
      )
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM "passes" ps WHERE ps."userId" = :userId AND ps."passedUserId" = p."userId")',
        { userId },
      )
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM "blocks" b WHERE b."blockerId" = :userId AND b."blockedId" = p."userId")',
        { userId },
      )
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM "blocks" b2 WHERE b2."blockedId" = :userId AND b2."blockerId" = p."userId")',
        { userId },
      )
      .andWhere(prefs.showVerifiedOnly ? 'p."verified" = true' : '1=1')
      // An indexed EXISTS on the candidate's own profile instead of a full
      // scan of the photos table.
      .andWhere(
        prefs.showProfilesWithPhotosOnly
          ? 'EXISTS (SELECT 1 FROM "photos" ph WHERE ph."profileId" = p.id)'
          : '1=1',
      )
      .andWhere(genderFilter ? 'p.gender = :gender' : '1=1', { gender: genderFilter })
      .orderBy('p."completionPercentage"', 'DESC')
      .take(limit * 2)
      .getMany();

    // M2: Fix falsy zero — use != null instead of && (which treats 0 as falsy)
    const withDistance = candidates
      .filter((c) => c.dateOfBirth != null) // M3: Reject candidates without DOB
      .map((c) => ({
        ...c,
        distanceKm:
          userLat != null && userLon != null && c.latitude != null && c.longitude != null
            ? this.haversineDistance(userLat, userLon, c.latitude, c.longitude)
            : 9999,
      }))
      .filter((c) => c.distanceKm <= prefs.maxDistanceKm);

    const ageFiltered = withDistance.filter((c) => {
      const age = this.calculateAge(c.dateOfBirth!);
      return age >= prefs.ageMin && age <= prefs.ageMax;
    });

    const sorted = ageFiltered
      .sort((a, b) => b.completionPercentage - a.completionPercentage)
      .slice(0, limit);

    // H1: Pass distanceKm into enrichCandidate so it's not lost
    return Promise.all(sorted.map((c) => this.enrichCandidate(c)));
  }

  private resolveGenderFilter(showMe: string): string | null {
    switch (showMe) {
      case 'men':
        return 'male';
      case 'women':
        return 'female';
      default:
        return null;
    }
  }

  private haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371;
    const dLat = this.toRad(lat2 - lat1);
    const dLon = this.toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.toRad(lat1)) *
        Math.cos(this.toRad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Number((R * c).toFixed(1));
  }

  private toRad(deg: number): number {
    return deg * (Math.PI / 180);
  }

  private calculateAge(dateOfBirth: Date): number {
    const today = new Date();
    const birth = new Date(dateOfBirth);
    let age = today.getFullYear() - birth.getFullYear();
    const monthDiff = today.getMonth() - birth.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
      age--;
    }
    return age;
  }

  // H1: Accept distanceKm as parameter instead of discarding it
  private async enrichCandidate(
    profile: Profile & { distanceKm?: number },
  ): Promise<CandidateProfile> {
    const [user, photos, interests] = await Promise.all([
      this.userRepo.findOne({ where: { id: profile.userId } }),
      this.photoRepo.find({ where: { profileId: profile.id }, order: { order: 'ASC' }, take: 5 }),
      this.getInterestNames(profile.id),
    ]);

    const age = profile.dateOfBirth ? this.calculateAge(profile.dateOfBirth) : 0;

    return {
      userId: profile.userId,
      fullName: user?.fullName || '',
      age,
      gender: profile.gender || '',
      bio: profile.bio || '',
      jobTitle: profile.jobTitle || '',
      city: profile.city || '',
      distanceKm: profile.distanceKm ?? 0,
      verified: profile.verified,
      completionPercentage: profile.completionPercentage,
      photos: photos.map((p) => ({ url: p.url, isPrimary: p.isPrimary })),
      interests,
      relationshipGoal: profile.relationshipGoal || '',
    };
  }

  private async getInterestNames(profileId: string): Promise<string[]> {
    const profileInterests = await this.profileInterestRepo.find({
      where: { profileId },
      relations: ['interest'],
    });
    return profileInterests.map((pi) => pi.interest?.name).filter((n): n is string => !!n);
  }
}
