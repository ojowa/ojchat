import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { UsersService } from './users.service';
import { DeckCacheService } from '../matching/deck-cache.service';
import {
  Appeal,
  Block,
  DailyStreak,
  Interest,
  Match,
  Photo,
  Profile,
  ProfileInterest,
  ProfilePrompt,
  Report,
  User,
  UserPreference,
  UserPrompt,
  VerificationRequest,
} from '@app/common/entities';

const makeUser = () => ({
  id: 'user-2',
  fullName: 'Ada Lovelace',
  dateOfBirth: new Date('1995-06-15T00:00:00.000Z'),
  gender: 'female',
  email: 'ada@example.com',
  phone: '+15550000000',
  role: 'user',
  status: 'active',
});

const makeProfile = () => ({
  id: 'profile-2',
  userId: 'user-2',
  firstName: 'Ada',
  lastName: 'Lovelace',
  bio: 'Mathematician',
  dateOfBirth: new Date('1995-06-15T00:00:00.000Z'),
  gender: 'female',
  jobTitle: 'Engineer',
  company: 'Analytical Engines Ltd',
  school: 'University of London',
  latitude: 51.5073512,
  longitude: -0.1277586,
  city: 'London',
  country: 'UK',
  relationshipGoal: 'long_term',
  verified: true,
  completionPercentage: 80,
  isActive: true,
  prompts: [],
});

describe('UsersService.getPublicProfile (privacy redaction)', () => {
  let service: UsersService;
  let moduleRef: TestingModule;

  beforeEach(async () => {
    moduleRef = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getRepositoryToken(User), useValue: { findOne: jest.fn() } },
        { provide: getRepositoryToken(Profile), useValue: { findOne: jest.fn() } },
        { provide: getRepositoryToken(UserPreference), useValue: {} },
        {
          provide: getRepositoryToken(Block),
          useValue: { findOne: jest.fn(), create: jest.fn(), save: jest.fn() },
        },
        { provide: getRepositoryToken(Report), useValue: {} },
        { provide: getRepositoryToken(Photo), useValue: { find: jest.fn() } },
        { provide: getRepositoryToken(UserPrompt), useValue: {} },
        { provide: getRepositoryToken(ProfilePrompt), useValue: {} },
        { provide: getRepositoryToken(Appeal), useValue: {} },
        { provide: getRepositoryToken(VerificationRequest), useValue: {} },
        { provide: getRepositoryToken(DailyStreak), useValue: {} },
        { provide: getRepositoryToken(Interest), useValue: {} },
        { provide: getRepositoryToken(ProfileInterest), useValue: { find: jest.fn() } },
        { provide: getRepositoryToken(Match), useValue: { find: jest.fn(), update: jest.fn() } },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          // The deck cache (audit B4). Disabled by default: without
          // REDIS_URL every cache call is a no-op.
          provide: DeckCacheService,
          useValue: {
            enabled: false,
            invalidatePair: jest.fn().mockResolvedValue(undefined),
            invalidate: jest.fn().mockResolvedValue(undefined),
            removeCandidate: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = moduleRef.get(UsersService);

    const userRepo = moduleRef.get<any>(getRepositoryToken(User));
    const profileRepo = moduleRef.get<any>(getRepositoryToken(Profile));
    const blockRepo = moduleRef.get<any>(getRepositoryToken(Block));
    const photoRepo = moduleRef.get<any>(getRepositoryToken(Photo));
    const profileInterestRepo = moduleRef.get<any>(getRepositoryToken(ProfileInterest));

    userRepo.findOne.mockResolvedValue(makeUser());
    profileRepo.findOne.mockResolvedValue(makeProfile());
    blockRepo.findOne.mockResolvedValue(null);
    photoRepo.find.mockResolvedValue([
      { id: 'photo-1', url: 'https://cdn/x.jpg', order: 0, isPrimary: true },
    ]);
    profileInterestRepo.find.mockResolvedValue([]);
  });

  it('does not leak exact coordinates or the exact date of birth', async () => {
    const result = await service.getPublicProfile('user-2', 'viewer-1');
    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain('51.5073512');
    expect(serialized).not.toContain('-0.1277586');
    expect(serialized).not.toContain('1995-06-15');
    expect(result.profile).not.toHaveProperty('latitude');
    expect(result.profile).not.toHaveProperty('longitude');
    expect(result.profile).not.toHaveProperty('dateOfBirth');
    expect(result).not.toHaveProperty('dateOfBirth');
  });

  it('returns age, photos and interests instead', async () => {
    const result = await service.getPublicProfile('user-2', 'viewer-1');

    expect(result.age).toBeGreaterThanOrEqual(18);
    expect(result.profile?.age).toBeGreaterThanOrEqual(18);
    expect(result.photos).toHaveLength(1);
    expect(result.profile?.photos).toHaveLength(1);
    expect(result.profile?.firstName).toBe('Ada');
  });

  it("does not leak the other user's contact details", async () => {
    const result = await service.getPublicProfile('user-2', 'viewer-1');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('ada@example.com');
    expect(serialized).not.toContain('+15550000000');
  });

  it('ends the match and tells both devices to purge the thread (audit H4)', async () => {
    const blockRepo = moduleRef.get<any>(getRepositoryToken(Block));
    const matchRepo = moduleRef.get<any>(getRepositoryToken(Match));
    const eventEmitter = moduleRef.get(EventEmitter2);

    blockRepo.create.mockReturnValue({ blockerId: 'user-1', blockedId: 'user-2' });
    blockRepo.save.mockImplementation(async (block: any) => ({ ...block, id: 'block-1' }));
    matchRepo.find.mockResolvedValue([
      {
        id: 'match-active',
        user1Id: 'user-2',
        user2Id: 'user-1',
        conversationId: 'conversation-1',
        isActive: true,
      },
      {
        id: 'match-already-ended',
        user1Id: 'user-1',
        user2Id: 'user-2',
        conversationId: 'conversation-2',
        isActive: false,
      },
    ]);
    matchRepo.update.mockResolvedValue(undefined);

    await service.blockUser('user-1', 'user-2');

    expect(matchRepo.update).toHaveBeenCalledTimes(1);
    expect(matchRepo.update).toHaveBeenCalledWith('match-active', { isActive: false });
    expect(eventEmitter.emit).toHaveBeenCalledWith('match.unmatch', {
      matchId: 'match-active',
      userId: 'user-1',
      user1Id: 'user-2',
      user2Id: 'user-1',
      conversationId: 'conversation-1',
    });
  });
});
