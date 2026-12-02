import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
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

describe('UsersService profiles and interests', () => {
  let service: UsersService;
  let moduleRef: TestingModule;
  const transactionManager = {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn((_entity: any, data: any) => data),
    save: jest.fn(async (_entity: any, entity: any) => entity),
    delete: jest.fn().mockResolvedValue(undefined),
    insert: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    transactionManager.findOne.mockReset();
    transactionManager.find.mockReset();
    transactionManager.create.mockReset().mockImplementation((_entity: any, data: any) => data);
    transactionManager.save
      .mockReset()
      .mockImplementation(async (_entity: any, entity: any) => entity);
    transactionManager.delete.mockReset().mockResolvedValue(undefined);
    transactionManager.insert.mockReset().mockResolvedValue(undefined);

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
        {
          provide: getDataSourceToken(),
          useValue: {
            transaction: jest.fn((work: (manager: typeof transactionManager) => unknown) =>
              work(transactionManager),
            ),
          },
        },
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

  it('includes saved interests when loading the current profile', async () => {
    const profileInterestRepo = moduleRef.get<any>(getRepositoryToken(ProfileInterest));
    profileInterestRepo.find.mockResolvedValue([
      { interest: { id: 'interest-1', name: 'Reading', category: 'Arts' } },
    ]);

    const result = await service.getProfile('user-2');

    expect(result.profile?.interests).toEqual([
      { id: 'interest-1', name: 'Reading', category: 'Arts' },
    ]);
  });

  it('saves selected interests and returns the persisted selection', async () => {
    transactionManager.findOne.mockResolvedValue(makeProfile());
    transactionManager.find.mockResolvedValue([{ id: 'interest-1' }]);
    const profileInterestRepo = moduleRef.get<any>(getRepositoryToken(ProfileInterest));
    profileInterestRepo.find.mockResolvedValue([
      { interest: { id: 'interest-1', name: 'Reading', category: 'Arts' } },
    ]);

    const result = await service.saveProfileInterests('user-2', ['interest-1']);

    expect(transactionManager.delete).toHaveBeenCalledWith(ProfileInterest, {
      profileId: 'profile-2',
    });
    expect(transactionManager.insert).toHaveBeenCalledWith(ProfileInterest, [
      { profileId: 'profile-2', interestId: 'interest-1' },
    ]);
    expect(result.interests).toEqual([{ id: 'interest-1', name: 'Reading', category: 'Arts' }]);
  });

  it('rejects unknown interests without deleting the current selection', async () => {
    transactionManager.findOne.mockResolvedValue(makeProfile());
    transactionManager.find.mockResolvedValue([]);

    await expect(service.saveProfileInterests('user-2', ['missing-interest'])).rejects.toThrow(
      'One or more selected interests are unavailable',
    );
    expect(transactionManager.delete).not.toHaveBeenCalled();
  });

  it('clears all interests when an empty selection is saved', async () => {
    transactionManager.findOne.mockResolvedValue(makeProfile());

    const result = await service.saveProfileInterests('user-2', []);

    expect(transactionManager.delete).toHaveBeenCalledWith(ProfileInterest, {
      profileId: 'profile-2',
    });
    expect(transactionManager.insert).not.toHaveBeenCalled();
    expect(result.interests).toEqual([]);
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
