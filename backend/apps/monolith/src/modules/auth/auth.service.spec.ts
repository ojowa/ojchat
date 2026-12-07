import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { Repository } from 'typeorm';
import { BiometricCredential, OtpCode, Session, User } from '@app/common/entities';
import { AuthService } from './auth.service';
import { EmailService } from './email.service';
import { PASSWORD_POLICY_MESSAGE } from './password-policy';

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
  let emailService: { sendOtpEmail: jest.Mock };
  let jwtService: { sign: jest.Mock; signAsync: jest.Mock; verify: jest.Mock };
  let eventEmitter: { emit: jest.Mock };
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
      sendOtpEmail: jest.fn().mockResolvedValue(true),
    };
    jwtService = {
      sign: jest.fn().mockReturnValue('reset.jwt'),
      signAsync: jest.fn().mockResolvedValue('session.jwt'),
      verify: jest.fn(),
    };
    eventEmitter = { emit: jest.fn() };
    service = new AuthService(
      userRepo as unknown as Repository<User>,
      sessionRepo as unknown as Repository<Session>,
      otpRepo as unknown as Repository<OtpCode>,
      {} as Repository<BiometricCredential>,
      jwtService as unknown as JwtService,
      eventEmitter as unknown as EventEmitter2,
      emailService as unknown as EmailService,
    );
  });

  it('stores only a keyed hash of the OTP and emails the raw 6-digit code', async () => {
    userRepo.findOne.mockResolvedValue(user);

    await service.forgotPassword({ email: ` ${user.email.toUpperCase()} ` });

    const stored = otpRepo.create.mock.calls[0][0];
    const code: string = emailService.sendOtpEmail.mock.calls[0][0].code;
    expect(code).toMatch(/^\d{6}$/);
    expect(stored.code).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.code).not.toBe(code);
    expect(stored).toMatchObject({
      userId: user.id,
      email: user.email,
      purpose: 'password_reset',
      attempts: 0,
      maxAttempts: 3,
    });
    expect(stored.expiresAt.getTime()).toBeGreaterThanOrEqual(Date.now() + 9 * 60 * 1000);
    expect(emailService.sendOtpEmail).toHaveBeenCalledWith({
      to: user.email,
      code,
      purpose: 'password_reset',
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

  it('does not send another code during the resend cooldown', async () => {
    userRepo.findOne.mockResolvedValue(user);
    otpRepo.findOne.mockResolvedValue({ id: 'recent-reset' });

    await service.forgotPassword({ email: user.email });

    expect(otpRepo.create).not.toHaveBeenCalled();
    expect(otpRepo.save).not.toHaveBeenCalled();
    expect(emailService.sendOtpEmail).not.toHaveBeenCalled();
  });

  it('revokes only the authenticated user session requested at logout', async () => {
    sessionRepo.update.mockResolvedValue({ affected: 1 });

    await service.logout({ userId: user.id, sessionId: 'session-current-device' });

    expect(sessionRepo.update).toHaveBeenCalledWith(
      { id: 'session-current-device', userId: user.id, isActive: true },
      { isActive: false },
    );
    expect(eventEmitter.emit).toHaveBeenCalledWith('user.logged_out', { userId: user.id });
  });

  it('does not revoke another user session when a foreign session id is supplied', async () => {
    sessionRepo.update.mockResolvedValue({ affected: 0 });

    const result = await service.logout({ userId: user.id, sessionId: 'foreign-session' });

    expect(result).toEqual({ loggedOut: true, sessionsRevoked: 0 });
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  it('uses the refresh token to scope logout when an older client has no session ID', async () => {
    sessionRepo.update.mockResolvedValue({ affected: 1 });

    await service.logout({
      userId: user.id,
      refreshToken: 'current-device-refresh-token',
    });

    expect(sessionRepo.update).toHaveBeenCalledWith(
      { refreshToken: 'current-device-refresh-token', userId: user.id, isActive: true },
      { isActive: false },
    );
  });

  it('enforces the rolling per-email request limit', async () => {
    userRepo.findOne.mockResolvedValue(user);
    otpRepo.count.mockResolvedValue(5);

    await service.forgotPassword({ email: user.email });

    expect(otpRepo.create).not.toHaveBeenCalled();
    expect(otpRepo.save).not.toHaveBeenCalled();
    expect(emailService.sendOtpEmail).not.toHaveBeenCalled();
  });

  it('returns the same response for known and unknown emails without waiting on delivery', async () => {
    userRepo.findOne.mockResolvedValue(null);
    const unknownEmailResponse = await service.forgotPassword({ email: 'unknown@example.com' });

    userRepo.findOne.mockResolvedValue(user);
    emailService.sendOtpEmail.mockReturnValue(new Promise(() => {}));
    const knownEmailResponse = await service.forgotPassword({ email: user.email });

    expect(knownEmailResponse).toEqual(unknownEmailResponse);
    expect(knownEmailResponse.message).toContain('reset code');
    expect(knownEmailResponse).not.toHaveProperty('emailSent');
  });

  it('exchanges a verified password_reset code for a short-lived reset token, not session tokens', async () => {
    userRepo.findOne.mockResolvedValue(user);
    await service.forgotPassword({ email: user.email });
    const stored = otpRepo.create.mock.calls[0][0];
    const code: string = emailService.sendOtpEmail.mock.calls[0][0].code;
    otpRepo.findOne.mockResolvedValue({
      id: 'otp-1',
      userId: user.id,
      code: stored.code,
      purpose: 'password_reset',
      attempts: 0,
      maxAttempts: 3,
      expiresAt: new Date(Date.now() + 60_000),
      verifiedAt: null,
    });

    const result = await service.verifyOtp({
      identifier: user.email,
      code,
      purpose: 'password_reset',
    });

    expect(result).toEqual({
      verified: true,
      purpose: 'password_reset',
      userId: user.id,
      resetToken: 'reset.jwt',
    });
    expect(jwtService.sign).toHaveBeenCalledWith(
      { sub: user.id, purpose: 'password_reset' },
      { expiresIn: '10m', secret: expect.any(String) },
    );
    expect(jwtService.signAsync).not.toHaveBeenCalled();
    expect(otpRepo.update).toHaveBeenCalledWith('otp-1', { verifiedAt: expect.any(Date) });
  });

  it('accepts a verified reset token and revokes sessions before returning', async () => {
    jwtService.verify.mockReturnValue({ sub: user.id, purpose: 'password_reset' });
    userRepo.findOne.mockResolvedValue(user);
    sessionRepo.update.mockResolvedValue({ affected: 2 });

    const result = await service.resetPassword({
      resetToken: 'reset.jwt',
      newPassword: 'Strong-pass-123!',
    });

    expect(jwtService.verify).toHaveBeenCalledWith('reset.jwt', { secret: expect.any(String) });
    expect(userRepo.update).toHaveBeenCalledWith(user.id, {
      passwordHash: expect.any(String),
    });
    expect(sessionRepo.update).toHaveBeenCalledWith(
      { userId: user.id, isActive: true },
      { isActive: false },
    );
    expect(eventEmitter.emit).toHaveBeenCalledWith('user.password_changed', {
      userId: user.id,
    });
    expect(result.passwordReset).toBe(true);
    expect(result.sessionsRevoked).toBe(2);
  });

  it('rejects a token issued for a different purpose', async () => {
    jwtService.verify.mockReturnValue({ sub: user.id, purpose: '2fa_verify' });

    await expect(
      service.resetPassword({ resetToken: 'some.jwt', newPassword: 'Strong-pass-123!' }),
    ).rejects.toThrow('Invalid or expired reset code');
    expect(userRepo.findOne).not.toHaveBeenCalled();
    expect(userRepo.update).not.toHaveBeenCalled();
  });

  it('rejects an expired or malformed token', async () => {
    jwtService.verify.mockImplementation(() => {
      throw new Error('jwt expired');
    });

    await expect(
      service.resetPassword({ resetToken: 'expired.jwt', newPassword: 'Strong-pass-123!' }),
    ).rejects.toThrow('Invalid or expired reset code');
    expect(userRepo.update).not.toHaveBeenCalled();
    expect(sessionRepo.update).not.toHaveBeenCalled();
  });

  it('rejects a weak new password before consuming the token', async () => {
    await expect(
      service.resetPassword({ resetToken: 'reset.jwt', newPassword: 'short' }),
    ).rejects.toThrow(PASSWORD_POLICY_MESSAGE);
    expect(jwtService.verify).not.toHaveBeenCalled();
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
  let emailService: { sendOtpEmail: jest.Mock };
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
