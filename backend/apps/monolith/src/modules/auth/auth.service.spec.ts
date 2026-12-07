import { createHash } from 'crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { Repository } from 'typeorm';
import { BiometricCredential, OtpCode, Session, User } from '@app/common/entities';
import { AuthService } from './auth.service';
import { EmailService } from './email.service';

describe('AuthService password reset', () => {
  const user = {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'person@example.com',
  };
  type RepoMock = {
    findOne: jest.Mock;
    update: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    count: jest.Mock;
    delete: jest.Mock;
    manager?: { transaction: jest.Mock };
  };
  type TestManager = { getRepository: jest.Mock };
  let userRepo: RepoMock;
  let sessionRepo: RepoMock;
  let otpRepo: RepoMock;
  let emailService: { sendPasswordResetEmail: jest.Mock; sendOtpEmail: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    userRepo = {
      findOne: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
      save: jest.fn(),
      count: jest.fn(),
      delete: jest.fn(),
    };
    const manager: TestManager = {
      getRepository: jest.fn((entity) => (entity === User ? userRepo : otpRepo)),
    };
    userRepo.manager = {
      transaction: jest.fn((callback: (manager: TestManager) => Promise<unknown>) =>
        callback(manager),
      ),
    };
    sessionRepo = {
      findOne: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
      save: jest.fn(),
      count: jest.fn(),
      delete: jest.fn(),
    };
    otpRepo = {
      create: jest.fn((record) => record),
      save: jest.fn(),
      findOne: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      delete: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    emailService = {
      sendPasswordResetEmail: jest.fn().mockResolvedValue(true),
      sendOtpEmail: jest.fn().mockResolvedValue(true),
    };
    service = new AuthService(
      userRepo as unknown as Repository<User>,
      sessionRepo as unknown as Repository<Session>,
      otpRepo as unknown as Repository<OtpCode>,
      {} as Repository<BiometricCredential>,
      {} as JwtService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      emailService as unknown as EmailService,
    );
  });

  it('stores only a hash and emails the generated reset token', async () => {
    userRepo.findOne.mockResolvedValue(user);

    await service.forgotPassword({ email: ` ${user.email.toUpperCase()} ` });

    const stored = otpRepo.create.mock.calls[0][0];
    const token = emailService.sendPasswordResetEmail.mock.calls[0][0].token;
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.code).toBe(createHash('sha256').update(token).digest('hex'));
    expect(stored.code).not.toBe(token);
    expect(emailService.sendPasswordResetEmail).toHaveBeenCalledWith({
      to: user.email,
      userId: user.id,
      token,
    });
    expect(userRepo.findOne).toHaveBeenCalledWith({
      where: { email: expect.anything() },
      lock: { mode: 'pessimistic_write' },
    });
    expect(otpRepo.update).toHaveBeenCalledWith(
      { userId: user.id, purpose: 'password_reset', verifiedAt: expect.anything() },
      { verifiedAt: expect.any(Date) },
    );
  });

  it('does not send another reset during the email cooldown', async () => {
    userRepo.findOne.mockResolvedValue(user);
    otpRepo.findOne.mockResolvedValue({ id: 'recent-reset' });

    await service.forgotPassword({ email: user.email });

    expect(otpRepo.create).not.toHaveBeenCalled();
    expect(otpRepo.save).not.toHaveBeenCalled();
    expect(emailService.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('enforces the rolling per-email request limit', async () => {
    userRepo.findOne.mockResolvedValue(user);
    otpRepo.count.mockResolvedValue(5);

    await service.forgotPassword({ email: user.email });

    expect(otpRepo.create).not.toHaveBeenCalled();
    expect(otpRepo.save).not.toHaveBeenCalled();
    expect(emailService.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('returns the same response for known and unknown emails without waiting on delivery', async () => {
    userRepo.findOne.mockResolvedValue(null);
    const unknownEmailResponse = await service.forgotPassword({ email: 'unknown@example.com' });

    userRepo.findOne.mockResolvedValue(user);
    emailService.sendPasswordResetEmail.mockReturnValue(new Promise(() => {}));
    const knownEmailResponse = await service.forgotPassword({ email: user.email });

    expect(knownEmailResponse).toEqual(unknownEmailResponse);
    expect(knownEmailResponse).not.toHaveProperty('emailSent');
  });

  it('accepts a pending unexpired token and consumes it before updating the password', async () => {
    const token = 'a'.repeat(64);
    const now = new Date();
    const otp = {
      id: 'otp-1',
      userId: user.id,
      attempts: 0,
      maxAttempts: 1,
      expiresAt: new Date(now.getTime() + 60_000),
    };
    otpRepo.findOne.mockResolvedValue(otp);
    userRepo.findOne.mockResolvedValue(user);
    sessionRepo.update.mockResolvedValue({ affected: 2 });

    const result = await service.resetPassword({
      userId: user.id,
      token,
      newPassword: 'Strong-pass-123!',
    });

    const where = otpRepo.findOne.mock.calls[0][0].where;
    expect(where.code).toBe(createHash('sha256').update(token).digest('hex'));
    expect(where.userId).toBe(user.id);
    expect(where.verifiedAt).toBeDefined();
    expect(where.expiresAt).toBeDefined();
    expect(otpRepo.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: otp.id, userId: user.id }),
      expect.objectContaining({ verifiedAt: expect.any(Date), attempts: 1 }),
    );
    expect(userRepo.update).toHaveBeenCalledWith(user.id, {
      passwordHash: expect.any(String),
    });
    expect(sessionRepo.update).toHaveBeenCalledWith(
      { userId: user.id, isActive: true },
      { isActive: false },
    );
    expect(result.sessionsRevoked).toBe(2);
  });

  it('rejects a token that is missing or expired', async () => {
    otpRepo.findOne.mockResolvedValue(null);

    await expect(
      service.resetPassword({
        userId: user.id,
        token: 'a'.repeat(64),
        newPassword: 'Strong-pass-123!',
      }),
    ).rejects.toThrow('Invalid or expired reset token');
    expect(userRepo.update).not.toHaveBeenCalled();
    expect(otpRepo.update).not.toHaveBeenCalled();
  });

  it('does not resolve a reset token for a different user', async () => {
    const otherUserId = '00000000-0000-4000-8000-000000000002';
    const token = 'a'.repeat(64);
    otpRepo.findOne.mockImplementation(({ where }) =>
      Promise.resolve(where.userId === user.id ? { userId: user.id } : null),
    );

    await expect(
      service.resetPassword({
        userId: otherUserId,
        token,
        newPassword: 'Strong-pass-123!',
      }),
    ).rejects.toThrow('Invalid or expired reset token');

    expect(otpRepo.findOne.mock.calls[0][0].where.userId).toBe(otherUserId);
    expect(userRepo.findOne).not.toHaveBeenCalled();
    expect(userRepo.update).not.toHaveBeenCalled();
  });
});

describe('AuthService OTP storage', () => {
  const identifier = 'person@example.com';
  type RepoMock = {
    findOne: jest.Mock;
    update: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    count: jest.Mock;
    delete: jest.Mock;
  };
  let userRepo: RepoMock;
  let otpRepo: RepoMock;
  let emailService: { sendOtpEmail: jest.Mock; sendPasswordResetEmail: jest.Mock };
  let service: AuthService;

  const pendingOtp = (code: string) => ({
    id: 'otp-1',
    code,
    purpose: 'registration',
    attempts: 0,
    maxAttempts: 3,
    expiresAt: new Date(Date.now() + 60_000),
    verifiedAt: null,
  });

  beforeEach(() => {
    userRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
      create: jest.fn(),
      save: jest.fn(),
      count: jest.fn(),
      delete: jest.fn(),
    };
    otpRepo = {
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      create: jest.fn((record) => record),
      save: jest.fn(),
      count: jest.fn(),
      delete: jest.fn(),
    };
    emailService = {
      sendOtpEmail: jest.fn().mockResolvedValue(true),
      sendPasswordResetEmail: jest.fn().mockResolvedValue(true),
    };
    service = new AuthService(
      userRepo as unknown as Repository<User>,
      {} as unknown as Repository<Session>,
      otpRepo as unknown as Repository<OtpCode>,
      {} as Repository<BiometricCredential>,
      {} as JwtService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      emailService as unknown as EmailService,
    );
  });

  it('persists only a keyed digest of the code and emails the raw code', async () => {
    await service.sendOtp({ channel: 'email', purpose: 'registration', identifier });

    const stored = otpRepo.create.mock.calls[0][0].code;
    const emailed: string = emailService.sendOtpEmail.mock.calls[0][0].code;
    expect(emailed).toMatch(/^\d{6}$/);
    expect(stored).toMatch(/^[a-f0-9]{64}$/);
    expect(stored).not.toBe(emailed);
  });

  it('verifies a correct code against the stored digest', async () => {
    await service.sendOtp({ channel: 'email', purpose: 'registration', identifier });
    const stored = otpRepo.create.mock.calls[0][0].code;
    const emailed: string = emailService.sendOtpEmail.mock.calls[0][0].code;
    otpRepo.findOne.mockResolvedValue(pendingOtp(stored));

    await service.verifyOtp({ identifier, code: emailed, purpose: 'registration' });

    expect(otpRepo.update).toHaveBeenCalledWith('otp-1', {
      verifiedAt: expect.any(Date),
    });
    expect(otpRepo.update).not.toHaveBeenCalledWith('otp-1', { attempts: 1 });
  });

  it('rejects an incorrect code without ever loading the raw code', async () => {
    await service.sendOtp({ channel: 'email', purpose: 'registration', identifier });
    const stored = otpRepo.create.mock.calls[0][0].code;
    const emailed: string = emailService.sendOtpEmail.mock.calls[0][0].code;
    const wrong = emailed === '000000' ? '111111' : '000000';
    otpRepo.findOne.mockResolvedValue(pendingOtp(stored));

    await expect(
      service.verifyOtp({ identifier, code: wrong, purpose: 'registration' }),
    ).rejects.toThrow('Invalid OTP code');
    expect(otpRepo.update).toHaveBeenCalledWith('otp-1', { attempts: 1 });
  });
});
