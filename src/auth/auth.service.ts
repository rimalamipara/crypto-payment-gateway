import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { randomBytes } from "node:crypto";

import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcrypt";

import { forgetLiveSession } from "../common/guards/jwt-auth.guard.ts";
import { adminTwoFactorRequired } from "../common/admin-2fa.ts";
import { limiter, tooMany } from "../common/rate-limit.ts";

import { PrismaService } from "../prisma/prisma.service.ts";
import { RolesService } from "../roles/roles.service.ts";
import { decryptSecret, encryptSecret, generateSecret, verifyTotp } from "./totp.ts";
import { AppSettingsService } from "../app-settings/app-settings.service.ts";
import { firebasePhoneFromIdToken } from "./firebase-verify.ts";
import { sendMail } from "./mailer.ts";
import { generateOtp, hashOtp, otpMatches, OTP_MAX_ATTEMPTS, OTP_TTL_MS } from "./otp.ts";
import { checkSmsVerification, startSmsVerification } from "./twilio-verify.ts";
import type { LoginDto } from "./dto/login.dto.ts";
import type { RegisterDto } from "./dto/register.dto.ts";

export interface AuthUserView {
  id: number;
  email: string;
  username: string | null;
  name: string | null;
  roles: string[];
  /** Only set by getProfile (/auth/me). */
  twoFactorEnabled?: boolean;
  twoFactorRequired?: boolean;
}

const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_SEC = 15 * 60;

export interface TwoFactorChallenge {
  twoFactorRequired: true;
  twoFactorToken: string;
}

export interface AuthTokensResponse {
  accessToken: string;
  tokenType: "Bearer";
  expiresIn: string;
  user: AuthUserView;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RolesService) private readonly rolesService: RolesService,
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(AppSettingsService) private readonly settings: AppSettingsService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthTokensResponse> {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.client.orm.public.User.where({ email })
      .select("id")
      .first();

    if (existing) {
      throw new ConflictException("Email is already registered");
    }

    if (dto.phone && (await this.findByPhone(dto.phone))) {
      throw new ConflictException("Phone is already registered");
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);
    const created = await this.prisma.client.orm.public.User.create({
      email,
      passwordHash,
      username: dto.username?.trim() || null,
      name: dto.name?.trim() || null,
      phone: dto.phone ?? null,
      isActive: true,
    });

    await this.rolesService.ensureDefaultUserRole(created.id);
    const roles = await this.rolesService.getUserRoleNames(created.id);

    return this.buildAuthResponse({
      id: created.id,
      email: created.email,
      username: created.username ?? null,
      name: created.name ?? null,
      roles,
    });
  }

  async login(dto: LoginDto, ip = "?"): Promise<AuthTokensResponse | TwoFactorChallenge> {
    if (!dto.email && !dto.phone) {
      throw new BadRequestException("Provide email or phone");
    }
    const user = dto.phone
      ? await this.findByPhone(dto.phone)
      : await this.prisma.client.orm.public.User.where({
          email: dto.email!.trim().toLowerCase(),
        }).first();

    // 5 wrong passwords per account and client IP, then 15 minutes off. Keyed by IP too so a stranger cannot lock the owner out.
    const lockKey = `login-fail|${(dto.email ?? dto.phone ?? "").trim().toLowerCase()}|${ip}`;
    const wait = limiter.blockedFor(lockKey, LOGIN_MAX_FAILS);
    if (wait > 0) throw tooMany(wait);
    if (!user || !user.isActive || !user.passwordHash || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      limiter.hit(lockKey, LOGIN_MAX_FAILS, LOGIN_LOCK_SEC);
      throw new UnauthorizedException("Invalid credentials");
    }
    limiter.reset(lockKey);
    return this.issueOrChallenge(user);
  }

  async loginWithGoogle(idToken: string): Promise<AuthTokensResponse | TwoFactorChallenge> {
    const clientId = this.settings.value("google.clientId");
    if (!clientId) {
      throw new BadRequestException("Google login is not configured");
    }
    // shortcut: Google tokeninfo endpoint (one HTTP call per login); switch to local JWKS verify if volume grows.
    const res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
    );
    const info = (await res.json().catch(() => ({}))) as {
      aud?: string;
      sub?: string;
      email?: string;
      email_verified?: string | boolean;
      name?: string;
    };
    if (
      !res.ok ||
      info.aud !== clientId ||
      !info.sub ||
      !info.email ||
      String(info.email_verified) !== "true"
    ) {
      throw new UnauthorizedException("Invalid Google token");
    }

    const email = info.email.toLowerCase();
    const orm = this.prisma.client.orm.public.User;
    let user =
      (await orm.where({ googleId: info.sub }).first()) ??
      (await orm.where({ email }).first());

    if (user && !user.isActive) {
      throw new UnauthorizedException("Invalid credentials");
    }
    if (user && !user.googleId) {
      await orm.where({ id: user.id }).update({ googleId: info.sub });
    }
    if (!user) {
      user = await orm.create({
        email,
        googleId: info.sub,
        name: info.name ?? null,
        // unusable random password: Google-only account
        passwordHash: await bcrypt.hash(randomBytes(32).toString("hex"), 12),
        isActive: true,
      });
      await this.rolesService.ensureDefaultUserRole(user.id);
    }
    return this.issueOrChallenge(user);
  }

  /** Challenge token uses a different secret than access tokens, so it can never be used as one. */
  private get challengeSecret() {
    return `${this.configService.getOrThrow<string>("jwt.secret")}:2fa`;
  }

  private get jwtSecret() {
    return this.configService.getOrThrow<string>("jwt.secret");
  }

  private async issueOrChallenge(user: {
    id: number;
    email: string;
    username?: string | null;
    name?: string | null;
    twoFactorEnabled?: boolean;
  }): Promise<AuthTokensResponse | TwoFactorChallenge> {
    if (!user.twoFactorEnabled) return this.issueFor(user);
    const twoFactorToken = await this.jwtService.signAsync(
      { sub: user.id },
      { secret: this.challengeSecret, expiresIn: "5m" },
    );
    return { twoFactorRequired: true, twoFactorToken };
  }

  async loginWithTwoFactor(twoFactorToken: string, code: string): Promise<AuthTokensResponse> {
    let userId: number;
    try {
      ({ sub: userId } = await this.jwtService.verifyAsync<{ sub: number }>(twoFactorToken, {
        secret: this.challengeSecret,
      }));
    } catch {
      throw new UnauthorizedException("Invalid or expired 2FA token");
    }
    const user = await this.prisma.client.orm.public.User.where({ id: userId }).first();
    if (!user || !user.isActive || !user.twoFactorEnabled || !user.twoFactorSecret) {
      throw new UnauthorizedException("Invalid or expired 2FA token");
    }
    // A 6-digit code can be guessed, so 5 wrong codes lock this account's 2FA step for 5 minutes.
    const lockKey = `2fa-fail|${userId}`;
    const wait = limiter.blockedFor(lockKey, 5);
    if (wait > 0) throw tooMany(wait);
    if (!verifyTotp(decryptSecret(user.twoFactorSecret, this.jwtSecret), code)) {
      limiter.hit(lockKey, 5, 300);
      throw new UnauthorizedException("Invalid 2FA code");
    }
    limiter.reset(lockKey);
    return this.issueFor(user);
  }

  async setupTwoFactor(userId: number) {
    const users = this.prisma.client.orm.public.User;
    const user = await users.where({ id: userId }).first();
    if (!user) throw new UnauthorizedException("User not found");
    if (user.twoFactorEnabled) throw new ConflictException("2FA is already enabled");
    const secret = generateSecret();
    await users.where({ id: userId }).update({ twoFactorSecret: encryptSecret(secret, this.jwtSecret) });
    const label = encodeURIComponent(`Gateway:${user.email}`);
    return { secret, otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=Gateway` };
  }

  async enableTwoFactor(userId: number, code: string) {
    const users = this.prisma.client.orm.public.User;
    const user = await users.where({ id: userId }).first();
    if (!user?.twoFactorSecret) throw new BadRequestException("Call /auth/2fa/setup first");
    if (!verifyTotp(decryptSecret(user.twoFactorSecret, this.jwtSecret), code)) {
      throw new BadRequestException("Invalid 2FA code");
    }
    await users.where({ id: userId }).update({ twoFactorEnabled: true });
    forgetLiveSession(userId);
    return { enabled: true };
  }

  async disableTwoFactor(userId: number, password: string, code: string) {
    const users = this.prisma.client.orm.public.User;
    const user = await users.where({ id: userId }).first();
    if (!user?.twoFactorEnabled || !user.twoFactorSecret) throw new BadRequestException("2FA is not enabled");
    if (adminTwoFactorRequired() && (await this.rolesService.getUserRoleNames(userId)).includes("admin")) {
      throw new ForbiddenException("Administrators cannot turn off two-factor authentication");
    }
    if (
      !(await bcrypt.compare(password, user.passwordHash)) ||
      !verifyTotp(decryptSecret(user.twoFactorSecret, this.jwtSecret), code)
    ) {
      throw new UnauthorizedException("Invalid password or 2FA code");
    }
    await users.where({ id: userId }).update({ twoFactorEnabled: false, twoFactorSecret: null });
    forgetLiveSession(userId);
    return { enabled: false };
  }

  private get twilio() {
    const accountSid = this.settings.value("twilio.accountSid");
    const authToken = this.settings.value("twilio.authToken");
    const serviceSid = this.settings.value("twilio.verifyServiceSid");
    if (!accountSid || !authToken || !serviceSid) {
      throw new BadRequestException("Phone verification is not configured");
    }
    return { accountSid, authToken, serviceSid };
  }

  private async assertPhoneFree(userId: number, phone: string) {
    const owner = await this.findByPhone(phone);
    if (owner && owner.id !== userId) throw new ConflictException("Phone is already registered");
  }

  async sendPhoneCode(userId: number, phone: string) {
    await this.assertProvider("twilio");
    const cfg = this.twilio;
    await this.assertPhoneFree(userId, phone);
    if (!(await startSmsVerification(cfg, phone))) {
      throw new BadRequestException("Could not send the verification code");
    }
    return { sent: true };
  }

  async verifyPhoneCode(userId: number, phone: string, code: string) {
    await this.assertProvider("twilio");
    const cfg = this.twilio;
    await this.assertPhoneFree(userId, phone);
    if (!(await checkSmsVerification(cfg, phone, code))) {
      throw new BadRequestException("Invalid or expired code");
    }
    await this.prisma.client.orm.public.User.where({ id: userId }).update({
      phone,
      phoneVerifiedAt: new Date().toISOString(),
    });
    return { phone, verified: true };
  }

  private async assertProvider(provider: "twilio" | "firebase") {
    if ((await this.settings.getAll()).phoneProvider !== provider) {
      throw new BadRequestException("This phone verification method is not enabled");
    }
  }

  async otpConfig() {
    const { phoneProvider, emailOtpEnabled } = await this.settings.getAll();
    return { phoneProvider, emailOtpEnabled };
  }

  async verifyFirebasePhone(userId: number, idToken: string) {
    await this.assertProvider("firebase");
    const apiKey = this.settings.value("firebase.apiKey");
    if (!apiKey) throw new BadRequestException("Firebase phone verification is not configured");
    const phone = await firebasePhoneFromIdToken(apiKey, idToken);
    if (!phone) throw new UnauthorizedException("Invalid Firebase token");
    await this.assertPhoneFree(userId, phone);
    await this.prisma.client.orm.public.User.where({ id: userId }).update({
      phone,
      phoneVerifiedAt: new Date().toISOString(),
    });
    return { phone, verified: true };
  }

  private get smtp() {
    const v = (k: string) => this.settings.value(k);
    const cfg = {
      host: v("smtp.host"),
      port: Number(v("smtp.port") || 587),
      user: v("smtp.user"),
      pass: v("smtp.pass"),
      from: v("smtp.from"),
    };
    if (!cfg.host || !cfg.from) throw new BadRequestException("Email verification is not configured");
    return cfg;
  }

  private async assertEmailOtpEnabled() {
    if (!(await this.settings.getAll()).emailOtpEnabled) {
      throw new BadRequestException("Email verification is not enabled");
    }
  }

  async sendEmailCode(userId: number) {
    await this.assertEmailOtpEnabled();
    const cfg = this.smtp;
    const user = await this.prisma.client.orm.public.User.where({ id: userId }).first();
    if (!user) throw new UnauthorizedException("User not found");
    const code = generateOtp();
    const otps = this.prisma.client.orm.public.EmailOtp;
    const data = {
      codeHash: hashOtp(userId, code),
      expiresAt: new Date(Date.now() + OTP_TTL_MS).toISOString(),
      attempts: 0,
    };
    const existing = await otps.where({ userId }).first();
    if (existing) await otps.where({ id: existing.id }).update(data);
    else await otps.create({ userId, ...data });
    await sendMail(cfg, user.email, "Your verification code", `Your code is ${code}. It expires in 10 minutes.`);
    return { sent: true };
  }

  async verifyEmailCode(userId: number, code: string) {
    await this.assertEmailOtpEnabled();
    const otps = this.prisma.client.orm.public.EmailOtp;
    const row = await otps.where({ userId }).first();
    if (!row || new Date(row.expiresAt).getTime() < Date.now() || row.attempts >= OTP_MAX_ATTEMPTS) {
      throw new BadRequestException("Invalid or expired code");
    }
    if (!otpMatches(userId, code, row.codeHash)) {
      await otps.where({ id: row.id }).update({ attempts: row.attempts + 1 });
      throw new BadRequestException("Invalid or expired code");
    }
    await otps.where({ id: row.id }).delete();
    await this.prisma.client.orm.public.User.where({ id: userId }).update({
      emailVerifiedAt: new Date().toISOString(),
    });
    return { verified: true };
  }

  private findByPhone(phone: string) {
    return this.prisma.client.orm.public.User.where({ phone }).first();
  }

  private async issueFor(user: {
    id: number;
    email: string;
    username?: string | null;
    name?: string | null;
  }): Promise<AuthTokensResponse> {
    const roles = await this.rolesService.getUserRoleNames(user.id);
    return this.buildAuthResponse({
      id: user.id,
      email: user.email,
      username: user.username ?? null,
      name: user.name ?? null,
      roles,
    });
  }

  /** Ends every session of this user (all devices), then signs the caller back in with a fresh token. */
  async signOutEverywhere(userId: number): Promise<AuthTokensResponse> {
    const users = this.prisma.client.orm.public.User;
    const user = await users.where({ id: userId }).first();
    if (!user || !user.isActive) throw new UnauthorizedException("User not found or inactive");
    await users.where({ id: userId }).update({ sessionsValidAfter: new Date().toISOString() });
    forgetLiveSession(userId);
    return this.issueFor(user);
  }

  async getProfile(userId: number): Promise<AuthUserView> {
    const user = await this.prisma.client.orm.public.User.where({ id: userId })
      .select("id", "email", "username", "name", "isActive", "twoFactorEnabled")
      .first();

    if (!user || !user.isActive) {
      throw new UnauthorizedException("User not found or inactive");
    }

    const roles = await this.rolesService.getUserRoleNames(user.id);
    return {
      id: user.id,
      email: user.email,
      username: user.username ?? null,
      name: user.name ?? null,
      roles,
      twoFactorEnabled: !!user.twoFactorEnabled,
      twoFactorRequired: roles.includes("admin") && adminTwoFactorRequired(),
    };
  }

  private async buildAuthResponse(user: AuthUserView): Promise<AuthTokensResponse> {
    const expiresIn = this.configService.get<string>("jwt.expiresIn", "1d");
    const accessToken = await this.jwtService.signAsync({
      sub: user.id,
      email: user.email,
      roles: user.roles,
    });

    return {
      accessToken,
      tokenType: "Bearer",
      expiresIn,
      user,
    };
  }
}
