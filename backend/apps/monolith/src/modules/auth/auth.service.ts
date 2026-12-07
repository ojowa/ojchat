import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, MoreThan, Raw, Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as bcrypt from 'bcryptjs';
import * as speakeasy from 'speakeasy';
import * as QRCode from 'qrcode';
import { createHmac, randomBytes } from 'crypto';
import {
  User,
  UserRole,
  UserStatus,
  Session,
  OtpCode,
  BiometricCredential,
} from '@app/common/entities';
import { v4 as uuid } from 'uuid';
import { EmailService } from './email.service';
import { isValidPassword, PASSWORD_POLICY_MESSAGE } from './password-policy';

const PASSWORD_RESET_COOLDOWN_MS = 2 * 60 * 1000;
const PASSWORD_RESET_WINDOW_MS = 60 * 60 * 1000;
const PASSWORD_RESET_MAX_REQUESTS_PER_WINDOW = 5;
const PASSWORD_RESET_OTP_TTL_MS = 10 * 60 * 1000;
const PASSWORD_RESET_TOKEN_TTL = '10m';
const FORGOT_PASSWORD_MIN_RESPONSE_MS = 300;

// OTP codes are 6-digit, low-entropy values, so storing them raw means anyone
// who reads the table (or a DB backup) can replay a still-valid code. They are
// persisted as HMAC-SHA256 digests keyed with a server-side secret, mirroring
// how passwords are stored as bcrypt hashes. Keyed hashing (rather than a
// plain digest) also stops an offline attacker from brute-forcing all 1,000,000
// possible codes against a leaked dump.
let otpHashKey: string | undefined;
function hashOtpCode(code: string): string {
  otpHashKey ??=
    process.env.OTP_HASH_SECRET ||
    process.env.JWT_SECRET ||
    randomBytes(32).toString('hex');
  return createHmac('sha256', otpHashKey).update('otp-code:').update(String(code)).digest('hex');
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(Session) private sessionRepo: Repository<Session>,
    @InjectRepository(OtpCode) private otpRepo: Repository<OtpCode>,
    @InjectRepository(BiometricCredential) private biometricRepo: Repository<BiometricCredential>,
    private jwtService: JwtService,
    private readonly eventEmitter: EventEmitter2,
    private readonly emailService: EmailService,
  ) {}

  async register(data: any) {
    const {
      email,
      phone,
      password,
      fullName,
      dateOfBirth,
      gender,
      deviceId,
      platform,
      osVersion,
      appVersion,
    } = data;
    if (!email || !password || !fullName || !dateOfBirth || !gender)
      throw new BadRequestException('Missing required fields');
    if (!isValidPassword(password)) throw new BadRequestException(PASSWORD_POLICY_MESSAGE);
    const existing = await this.userRepo.findOne({
      where: [{ email }, ...(phone ? [{ phone }] : [])],
    });
    if (existing)
      throw new ConflictException(
        existing.email === email ? 'Email already registered' : 'Phone already registered',
      );
    const dob = new Date(dateOfBirth);
    const age = Math.floor((Date.now() - dob.getTime()) / (365.25 * 24 * 60 * 60 * 1000));
    if (age < 18) throw new BadRequestException('Must be at least 18 years old');
    const passwordHash = await bcrypt.hash(password, 12);
    const user = this.userRepo.create({
      email,
      phone,
      passwordHash,
      fullName,
      dateOfBirth: dob,
      gender,
      role: UserRole.USER,
      status: UserStatus.PENDING_VERIFICATION,
    });
    const saved = await this.userRepo.save(user);
    const tokens = await this.generateTokens(saved);
    const session = await this.createSession(
      saved.id,
      tokens.refreshToken,
      deviceId,
      platform,
      osVersion,
      appVersion,
    );
    this.eventEmitter.emit('user.created', {
      userId: saved.id,
      email: saved.email,
      phone: saved.phone,
      fullName: saved.fullName,
      gender: saved.gender,
      dateOfBirth: saved.dateOfBirth,
    });
    return {
      user: this.sanitizeUser(saved),
      tokens: { ...tokens, expiresIn: 900 },
      sessionId: session.id,
      requiresEmailVerification: true,
      requiresProfileSetup: true,
    };
  }

  async login(data: any) {
    const { identifier, password, deviceId, platform, osVersion, appVersion } = data;
    if (!identifier || !password) throw new BadRequestException('Missing credentials');
    const user = await this.userRepo.findOne({
      where: [{ email: identifier }, { phone: identifier }],
    });
    if (!user) throw new UnauthorizedException('Invalid credentials');
    if (user.lockUntil && user.lockUntil > new Date())
      throw new UnauthorizedException('Account temporarily locked. Try again later.');
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      await this.handleFailedLogin(user);
      throw new UnauthorizedException('Invalid credentials');
    }
    if (user.status === UserStatus.SUSPENDED)
      throw new UnauthorizedException('Account is suspended');
    if (user.status === UserStatus.BANNED)
      throw new UnauthorizedException('Account has been banned');
    if (user.status === UserStatus.DEACTIVATED)
      throw new UnauthorizedException('Account is deactivated');

    if (user.twoFactorEnabled) {
      const tempToken = this.jwtService.sign(
        { sub: user.id, purpose: '2fa_verify' },
        { expiresIn: '5m', secret: process.env.JWT_SECRET || '' },
      );
      return {
        requires2fa: true,
        tempToken,
        method: user.twoFactorMethod,
        user: this.sanitizeUser(user),
      };
    }

    await this.userRepo.update(user.id, {
      loginAttempts: 0,
      lockUntil: undefined as any,
      lastLoginAt: new Date(),
      lastActiveAt: new Date(),
      status: user.status === UserStatus.PENDING_VERIFICATION ? user.status : UserStatus.ACTIVE,
    });
    const tokens = await this.generateTokens(user);
    const session = await this.createSession(
      user.id,
      tokens.refreshToken,
      deviceId,
      platform,
      osVersion,
      appVersion,
    );
    this.eventEmitter.emit('user.logged_in', { userId: user.id, email: user.email });
    return {
      user: this.sanitizeUser(user),
      tokens: { ...tokens, expiresIn: 900 },
      sessionId: session.id,
      requires2fa: false,
    };
  }

  async refresh(data: any) {
    const { refreshToken, deviceId, platform, osVersion, appVersion } = data;
    if (!refreshToken) throw new BadRequestException('Refresh token required');
    const activeSession = await this.sessionRepo.findOne({ where: { refreshToken, isActive: true } });
    if (!activeSession) throw new UnauthorizedException('Invalid refresh token');
    if (activeSession.expiresAt < new Date()) throw new UnauthorizedException('Refresh token expired');
    const user = await this.userRepo.findOne({ where: { id: activeSession.userId } });
    if (!user || user.status === UserStatus.SUSPENDED)
      throw new UnauthorizedException('Account not available');
    await this.sessionRepo.update(activeSession.id, { isActive: false });
    const tokens = await this.generateTokens(user);
    const session = await this.createSession(
      user.id,
      tokens.refreshToken,
      deviceId,
      platform,
      osVersion,
      appVersion,
    );
    return { tokens: { ...tokens, expiresIn: 900 }, sessionId: session.id };
  }

  async logout(data: any) {
    const { userId, sessionId, refreshToken } = data;
    if (!userId) throw new UnauthorizedException('Authenticated user required');
    let sessionsRevoked: number | undefined;
    if (sessionId || refreshToken) {
      const sessionCriteria = sessionId
        ? { id: sessionId, userId, isActive: true }
        : { refreshToken, userId, isActive: true };
      const result = await this.sessionRepo.update(
        sessionCriteria,
        { isActive: false },
      );
      if (result.affected === 0) return { loggedOut: true, sessionsRevoked: 0 };
      sessionsRevoked = result.affected ?? 1;
    } else {
      const result = await this.sessionRepo.update(
        { userId, isActive: true },
        { isActive: false },
      );
      sessionsRevoked = result.affected;
    }
    this.eventEmitter.emit('user.logged_out', { userId });
    return { loggedOut: true, sessionsRevoked };
  }

  async sendOtp(data: any) {
    const { channel, purpose, identifier } = data;
    if (!channel || !purpose || !identifier)
      throw new BadRequestException('Missing required fields');
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
    // Only the keyed digest goes to the database; the raw code exists solely in
    // the outbound email/SMS.
    const otpData: any = {
      code: hashOtpCode(code),
      purpose,
      expiresAt,
      attempts: 0,
      maxAttempts: 3,
    };
    if (channel === 'email') otpData.email = identifier;
    else otpData.phone = identifier;

    // Link the OTP to the user so verification can activate the account and
    // issue tokens. Without this, verifyOtp() has no user to act on.
    const user = channel === 'email'
      ? await this.userRepo.findOne({ where: { email: identifier } })
      : await this.userRepo.findOne({ where: { phone: identifier } });
    if (user) otpData.userId = user.id;

    const otp = this.otpRepo.create(otpData);
    await this.otpRepo.save(otp);

    // Dispatch the email (best-effort — never fails the request, since the OTP
    // is already stored and the user can hit "Resend").
    if (channel === 'email') {
      await this.emailService.sendOtpEmail({ to: identifier, code, purpose });
    }

    const masked = identifier.includes('@')
      ? identifier.replace(/(.{2})(.*)(@.*)/, '$1***$3')
      : identifier.replace(/(.{3})(.*)(.{2})/, '$1***$3');
    return { otpSent: true, channel, expiresIn: 300, maskedIdentifier: masked };
  }

  async verifyOtp(data: any) {
    const { identifier, code, purpose } = data;
    if (!identifier || !code || !purpose) throw new BadRequestException('Missing required fields');
    const where: any = { purpose, verifiedAt: null };
    if (identifier.includes('@')) where.email = identifier;
    else where.phone = identifier;
    const otp = await this.otpRepo.findOne({ where, order: { createdAt: 'DESC' } });
    if (!otp) throw new BadRequestException('No pending OTP found');
    if (otp.expiresAt < new Date()) throw new BadRequestException('OTP expired');
    if (otp.attempts >= otp.maxAttempts) throw new BadRequestException('Too many failed attempts');
    if (otp.code !== hashOtpCode(code)) {
      await this.otpRepo.update(otp.id, { attempts: otp.attempts + 1 });
      throw new BadRequestException('Invalid OTP code');
    }
    await this.otpRepo.update(otp.id, { verifiedAt: new Date() });
    const user = otp.userId ? await this.userRepo.findOne({ where: { id: otp.userId } }) : null;
    if (user) {
      if (purpose === 'registration') {
        await this.userRepo.update(user.id, { emailVerified: true, status: UserStatus.ACTIVE });
        this.eventEmitter.emit('user.email_verified', { userId: user.id, email: user.email });
      } else if (purpose === 'phone_verify') {
        await this.userRepo.update(user.id, { phoneVerified: true });
        this.eventEmitter.emit('user.phone_verified', { userId: user.id, phone: user.phone });
      } else if (purpose === 'password_reset') {
        // The caller is not authenticated yet and still has to choose a new
        // password, so hand back a short-lived, purpose-scoped credential
        // instead of session tokens (mirrors the 2fa_verify temp token).
        const resetToken = this.jwtService.sign(
          { sub: user.id, purpose: 'password_reset' },
          { expiresIn: PASSWORD_RESET_TOKEN_TTL, secret: process.env.JWT_SECRET || '' },
        );
        return { verified: true, purpose, userId: user.id, resetToken };
      }
      const tokens = await this.generateTokens(user);
      const session = await this.createSession(user.id, tokens.refreshToken);
      const fresh = await this.userRepo.findOne({ where: { id: user.id } });
      return {
        verified: true,
        purpose,
        userId: user.id,
        user: this.sanitizeUser(fresh ?? user),
        tokens: { ...tokens, expiresIn: 900 },
        sessionId: session.id,
      };
    }
    // A password_reset code without a linked account cannot be redeemed for
    // a reset token — fail loudly instead of returning a token-less success.
    if (purpose === 'password_reset') throw new BadRequestException('No pending OTP found');
    return { verified: true, purpose };
  }

  async forgotPassword(data: any) {
    const responseStartedAt = Date.now();
    const { email } = data;
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (normalizedEmail) {
      const resetRequest = await this.userRepo.manager.transaction(async (manager) => {
        const user = await manager.getRepository(User).findOne({
          where: {
            email: Raw(
              (columnAlias) => `LOWER(${columnAlias}) = :normalizedEmail`,
              { normalizedEmail },
            ),
          },
          lock: { mode: 'pessimistic_write' },
        });
        if (!user) return null;

        const now = new Date();
        const cooldownStart = new Date(now.getTime() - PASSWORD_RESET_COOLDOWN_MS);
        const windowStart = new Date(now.getTime() - PASSWORD_RESET_WINDOW_MS);
        const otpRepo = manager.getRepository(OtpCode);
        const recentRequest = await otpRepo.findOne({
          where: {
            userId: user.id,
            purpose: 'password_reset',
            createdAt: MoreThan(cooldownStart),
          },
          order: { createdAt: 'DESC' },
        });
        const requestCount = await otpRepo.count({
          where: {
            userId: user.id,
            purpose: 'password_reset',
            createdAt: MoreThan(windowStart),
          },
        });
        if (recentRequest || requestCount >= PASSWORD_RESET_MAX_REQUESTS_PER_WINDOW) return null;

        await otpRepo.delete({
          userId: user.id,
          purpose: 'password_reset',
          createdAt: LessThan(windowStart),
        });
        await otpRepo.update(
          { userId: user.id, purpose: 'password_reset', verifiedAt: IsNull() },
          { verifiedAt: now },
        );
        // 6-digit OTP, same shape as every other code in the system: the
        // mobile app enters it on a dedicated screen and exchanges it for a
        // short-lived reset token instead of following an emailed link.
        const code = Math.floor(100000 + Math.random() * 900000).toString();
        const otp = otpRepo.create({
          userId: user.id,
          email: user.email,
          code: hashOtpCode(code),
          purpose: 'password_reset',
          expiresAt: new Date(now.getTime() + PASSWORD_RESET_OTP_TTL_MS),
          attempts: 0,
          maxAttempts: 3,
        });
        await otpRepo.save(otp);
        return { to: user.email, userId: user.id, code };
      });

      if (resetRequest) {
        void this.emailService
          .sendOtpEmail({
            to: resetRequest.to,
            code: resetRequest.code,
            purpose: 'password_reset',
          })
          .catch((error: unknown) => {
            this.logger.error(
              `Unexpected password reset OTP email failure: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          });
      }
    }
    const remainingDelay = FORGOT_PASSWORD_MIN_RESPONSE_MS - (Date.now() - responseStartedAt);
    if (remainingDelay > 0) {
      await new Promise((resolve) => setTimeout(resolve, remainingDelay));
    }
    return {
      message: 'If an account exists with this email, a password reset code will be sent.',
    };
  }

  async resetPassword(data: any) {
    const { resetToken, newPassword } = data;
    if (!resetToken || !newPassword) throw new BadRequestException('Missing required fields');
    if (!isValidPassword(newPassword)) throw new BadRequestException(PASSWORD_POLICY_MESSAGE);
    // The reset token is the proof that verifyOtp() already consumed a valid
    // password_reset code for this user; it is short-lived and purpose-scoped,
    // so possession of it is equivalent to possession of the code.
    let payload: any;
    try {
      payload = this.jwtService.verify(resetToken, { secret: process.env.JWT_SECRET || '' });
    } catch {
      throw new BadRequestException('Invalid or expired reset code');
    }
    if (payload?.purpose !== 'password_reset' || !payload.sub)
      throw new BadRequestException('Invalid or expired reset code');
    const user = await this.userRepo.findOne({ where: { id: payload.sub } });
    if (!user) throw new BadRequestException('Invalid or expired reset code');
    const passwordHash = await bcrypt.hash(newPassword, 12);
    await this.userRepo.update(user.id, { passwordHash });
    const sessionRevocation = await this.sessionRepo.update(
      { userId: user.id, isActive: true },
      { isActive: false },
    );
    this.eventEmitter.emit('user.password_changed', { userId: user.id });
    return {
      passwordReset: true,
      ...(sessionRevocation.affected !== undefined
        ? { sessionsRevoked: sessionRevocation.affected }
        : {}),
      message: 'Password updated. All sessions have been revoked.',
    };
  }

  async changePassword(userId: string, data: any) {
    const { currentPassword, newPassword } = data;
    if (!currentPassword || !newPassword) throw new BadRequestException('Missing required fields');
    if (!isValidPassword(newPassword)) throw new BadRequestException(PASSWORD_POLICY_MESSAGE);
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    const valid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!valid) throw new BadRequestException('Current password is incorrect');
    const passwordHash = await bcrypt.hash(newPassword, 12);
    await this.userRepo.update(userId, { passwordHash });
    await this.sessionRepo.update({ userId, isActive: true }, { isActive: false });
    this.eventEmitter.emit('user.password_changed', { userId });
    return {
      passwordChanged: true,
      message: 'Password updated. Other sessions have been revoked.',
    };
  }

  async getDevices(userId: string) {
    const sessions = await this.sessionRepo.find({
      where: { userId, isActive: true },
      order: { createdAt: 'DESC' },
    });
    return {
      devices: sessions.map((s) => ({
        deviceId: s.deviceId,
        deviceType: s.deviceType,
        deviceName: s.deviceName,
        ipAddress: s.ipAddress,
        lastActiveAt: s.createdAt,
        createdAt: s.createdAt,
      })),
    };
  }

  async revokeDevice(userId: string, deviceId: string) {
    const session = await this.sessionRepo.findOne({ where: { id: deviceId, userId } });
    if (!session) throw new NotFoundException('Device not found');
    await this.sessionRepo.update(session.id, { isActive: false });
    return { revoked: true, deviceId };
  }

  async registerBiometric(userId: string, data: any) {
    const { deviceId, biometricType, publicKey, credentialId } = data;
    if (!deviceId || !biometricType || !publicKey || !credentialId)
      throw new BadRequestException('Missing required fields');
    const existing = await this.biometricRepo.findOne({ where: { credentialId } });
    if (existing) throw new ConflictException('Biometric credential already registered');
    const credential = this.biometricRepo.create({
      userId,
      deviceId,
      biometricType,
      publicKey,
      credentialId,
      isActive: true,
    });
    const saved = await this.biometricRepo.save(credential);
    return {
      biometricId: saved.id,
      biometricType,
      credentialId,
      enabled: true,
      createdAt: saved.createdAt,
    };
  }

  async biometricLogin(data: any) {
    const { credentialId, signature, challenge } = data;
    if (!credentialId || !signature || !challenge)
      throw new BadRequestException('Missing required fields');
    const credential = await this.biometricRepo.findOne({
      where: { credentialId, isActive: true },
    });
    if (!credential) throw new UnauthorizedException('Biometric credential not found');
    const user = await this.userRepo.findOne({ where: { id: credential.userId } });
    if (!user) throw new UnauthorizedException('User not found');
    if (user.status === UserStatus.SUSPENDED)
      throw new UnauthorizedException('Account is suspended');
    if (user.status === UserStatus.BANNED)
      throw new UnauthorizedException('Account has been banned');
    await this.userRepo.update(user.id, { lastLoginAt: new Date(), lastActiveAt: new Date() });
    const tokens = await this.generateTokens(user);
    const session = await this.createSession(user.id, tokens.refreshToken);
    return {
      user: this.sanitizeUser(user),
      tokens: { ...tokens, expiresIn: 900 },
      sessionId: session.id,
    };
  }

  async removeBiometric(userId: string, biometricId: string) {
    if (!biometricId) throw new BadRequestException('Biometric ID required');
    const credential = await this.biometricRepo.findOne({ where: { id: biometricId, userId } });
    if (!credential) throw new NotFoundException('Biometric credential not found');
    await this.biometricRepo.remove(credential);
    return { removed: true, biometricId };
  }

  async get2FASettings(userId: string) {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    return {
      enabled: user.twoFactorEnabled,
      method: user.twoFactorMethod,
      phone: user.phone ? user.phone.replace(/(.{3})(.*)(.{2})/, '$1***$3') : null,
      email: user.email ? user.email.replace(/(.{2})(.*)(@.*)/, '$1***$3') : null,
    };
  }

  async toggle2FA(userId: string, data: any) {
    const { enabled, method } = data;
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    if (enabled && method === 'authenticator') {
      throw new BadRequestException('Use /auth/2fa/setup to enable authenticator app');
    }

    await this.userRepo.update(userId, {
      twoFactorEnabled: enabled,
      twoFactorMethod: method || 'sms',
      twoFactorSecret: enabled ? user.twoFactorSecret : undefined,
    });
    return { twoFactorEnabled: enabled, method: method || 'sms' };
  }

  async setup2FA(userId: string) {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (user.twoFactorEnabled && user.twoFactorMethod === 'authenticator') {
      throw new BadRequestException('Authenticator app is already enabled. Disable it first.');
    }

    const secret = speakeasy.generateSecret({ length: 20 }).base32;
    const otpauth = speakeasy.otpauthURL({
      secret,
      label: user.email,
      issuer: 'OJChat',
      algorithm: 'sha1',
    });
    const qrCodeUrl = await QRCode.toDataURL(otpauth);

    await this.userRepo.update(userId, {
      twoFactorSecret: secret,
      twoFactorMethod: 'authenticator',
      twoFactorEnabled: false,
    });

    return { secret, qrCodeUrl, otpauth };
  }

  async verify2FASetup(userId: string, code: string) {
    if (!code || code.length !== 6) throw new BadRequestException('Invalid code format');
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (!user.twoFactorSecret)
      throw new BadRequestException('No 2FA setup in progress. Call /auth/2fa/setup first.');

    const result = speakeasy.totp.verify({
      secret: user.twoFactorSecret,
      token: code,
      algorithm: 'sha1',
    });
    if (!result) throw new BadRequestException('Invalid verification code. Try again.');

    await this.userRepo.update(userId, {
      twoFactorEnabled: true,
      twoFactorMethod: 'authenticator',
    });

    return {
      twoFactorEnabled: true,
      method: 'authenticator',
      message: 'Authenticator app enabled successfully',
    };
  }

  async verify2FALogin(tempToken: string, code: string) {
    if (!tempToken || !code) throw new BadRequestException('Missing tempToken or code');
    if (code.length !== 6) throw new BadRequestException('Invalid code format');

    let payload: any;
    try {
      payload = this.jwtService.verify(tempToken, { secret: process.env.JWT_SECRET || '' });
    } catch {
      throw new UnauthorizedException('Invalid or expired verification token');
    }
    if (payload.purpose !== '2fa_verify') throw new UnauthorizedException('Invalid token purpose');

    const user = await this.userRepo.findOne({ where: { id: payload.sub } });
    if (!user) throw new UnauthorizedException('User not found');
    if (!user.twoFactorEnabled || !user.twoFactorSecret)
      throw new BadRequestException('2FA is not enabled');

    const result = speakeasy.totp.verify({
      secret: user.twoFactorSecret,
      token: code,
      algorithm: 'sha1',
    });
    if (!result) throw new BadRequestException('Invalid verification code');

    await this.userRepo.update(user.id, {
      loginAttempts: 0,
      lockUntil: undefined as any,
      lastLoginAt: new Date(),
      lastActiveAt: new Date(),
      status: user.status === UserStatus.PENDING_VERIFICATION ? user.status : UserStatus.ACTIVE,
    });

    const tokens = await this.generateTokens(user);
    const session = await this.createSession(user.id, tokens.refreshToken);
    this.eventEmitter.emit('user.logged_in', { userId: user.id, email: user.email });
    return {
      user: this.sanitizeUser(user),
      tokens: { ...tokens, expiresIn: 900 },
      sessionId: session.id,
    };
  }

  async disable2FA(userId: string, code: string) {
    if (!code || code.length !== 6) throw new BadRequestException('Invalid code format');
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (!user.twoFactorEnabled) throw new BadRequestException('2FA is not enabled');
    if (!user.twoFactorSecret) throw new BadRequestException('No 2FA secret found');

    const result = speakeasy.totp.verify({
      secret: user.twoFactorSecret,
      token: code,
      algorithm: 'sha1',
    });
    if (!result) throw new BadRequestException('Invalid verification code');

    await this.userRepo.update(userId, {
      twoFactorEnabled: false,
      twoFactorSecret: undefined,
      twoFactorMethod: undefined,
    });

    return { twoFactorEnabled: false, message: 'Two-factor authentication disabled' };
  }

  private async createSession(
    userId: string,
    refreshToken: string,
    deviceId?: string,
    platform?: string,
    osVersion?: string,
    appVersion?: string,
  ) {
    const session = this.sessionRepo.create({
      userId,
      refreshToken,
      deviceId: deviceId || uuid(),
      deviceType: platform,
      ipAddress: '0.0.0.0',
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      isActive: true,
    });
    return this.sessionRepo.save(session);
  }

  private async generateTokens(user: User) {
    const payload = { sub: user.id, email: user.email, role: user.role };
    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        expiresIn: '15m',
        secret: process.env.JWT_SECRET || '',
      }),
      this.jwtService.signAsync(payload, {
        expiresIn: '30d',
        secret: process.env.JWT_REFRESH_SECRET || '',
      }),
    ]);
    return { accessToken, refreshToken };
  }

  private async handleFailedLogin(user: User) {
    const attempts = user.loginAttempts + 1;
    const update: any = { loginAttempts: attempts };
    if (attempts >= 5) update.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
    await this.userRepo.update(user.id, update);
  }

  private sanitizeUser(user: User) {
    const { passwordHash, ...result } = user;
    return result;
  }
}
