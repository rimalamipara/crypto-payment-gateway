import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { CurrentUser } from "../common/decorators/current-user.decorator.ts";
import { DEFAULT_ROLES } from "../common/constants/roles.constants.ts";
import { Roles } from "../common/decorators/roles.decorator.ts";
import { Public } from "../common/decorators/public.decorator.ts";
import { RateLimit } from "../common/rate-limit.ts";
import type { AuthenticatedUser } from "../common/interfaces/authenticated-user.interface.ts";
import { AuthService } from "./auth.service.ts";
import { SignInsService, type ClientInfo } from "./sign-ins.service.ts";
import {
  AuthTokensResponseDto,
  AuthUserDto,
} from "./dto/auth-response.dto.ts";
import { GoogleLoginDto } from "./dto/google-login.dto.ts";
import { DisableTwoFactorDto, TwoFactorCodeDto, TwoFactorLoginDto } from "./dto/two-factor.dto.ts";
import { EmailVerifyDto, FirebasePhoneDto } from "./dto/otp.dto.ts";
import { PhoneSendDto, PhoneVerifyDto } from "./dto/phone.dto.ts";
import { LoginDto } from "./dto/login.dto.ts";
import { RegisterDto } from "./dto/register.dto.ts";

interface RequestInfo {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
}

function clientOf(req: RequestInfo): ClientInfo {
  const ua = req.headers["user-agent"];
  return { ip: req.ip ?? "?", userAgent: (Array.isArray(ua) ? ua[0] : ua) ?? "" };
}

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(SignInsService) private readonly signIns: SignInsService,
  ) {}

  @Public()
  @RateLimit(5, 60)
  @Post("register")
  @ApiOperation({ summary: "Register a new user (gets default `user` role)" })
  @ApiCreatedResponse({ type: () => AuthTokensResponseDto })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Public()
  @RateLimit(10, 60)
  @Post("login")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Login and receive a JWT access token" })
  @ApiOkResponse({ type: () => AuthTokensResponseDto })
  @ApiUnauthorizedResponse({ description: "Invalid credentials" })
  async login(@Body() dto: LoginDto, @Req() req: RequestInfo) {
    const client = clientOf(req);
    const email = (dto.email ?? dto.phone ?? "").trim().toLowerCase();
    try {
      const result = await this.authService.login(dto, client.ip);
      if ("accessToken" in result) await this.signIns.record({ userId: result.user.id, email, client, success: true });
      return result;
    } catch (err) {
      if (err instanceof UnauthorizedException) await this.signIns.record({ email, client, success: false, reason: "bad_credentials" });
      throw err;
    }
  }

  @Public()
  @RateLimit(10, 60)
  @Post("google")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Login/register with a Google ID token" })
  @ApiOkResponse({ type: () => AuthTokensResponseDto })
  async google(@Body() dto: GoogleLoginDto, @Req() req: RequestInfo) {
    const result = await this.authService.loginWithGoogle(dto.idToken);
    if ("accessToken" in result) await this.signIns.record({ userId: result.user.id, email: result.user.email, client: clientOf(req), success: true });
    return result;
  }

  @Public()
  @RateLimit(10, 60)
  @Post("2fa/login")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Complete login with the TOTP code after a twoFactorRequired response" })
  @ApiOkResponse({ type: () => AuthTokensResponseDto })
  async twoFactorLogin(@Body() dto: TwoFactorLoginDto, @Req() req: RequestInfo) {
    const result = await this.authService.loginWithTwoFactor(dto.twoFactorToken, dto.code);
    await this.signIns.record({ userId: result.user.id, email: result.user.email, client: clientOf(req), success: true });
    return result;
  }

  @Post("2fa/setup")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Generate a TOTP secret + otpauth URL (not active until /2fa/enable)" })
  twoFactorSetup(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.setupTwoFactor(user.id);
  }

  @Post("2fa/enable")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Activate 2FA by confirming a code" })
  twoFactorEnable(@CurrentUser() user: AuthenticatedUser, @Body() dto: TwoFactorCodeDto) {
    return this.authService.enableTwoFactor(user.id, dto.code);
  }

  @Post("2fa/disable")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Disable 2FA (needs password + current code)" })
  twoFactorDisable(@CurrentUser() user: AuthenticatedUser, @Body() dto: DisableTwoFactorDto) {
    return this.authService.disableTwoFactor(user.id, dto.password, dto.code);
  }

  @Public()
  @Get("otp-config")
  @ApiOperation({ summary: "Which phone OTP provider and email OTP the admin enabled (for the UI)" })
  otpConfig() {
    return this.authService.otpConfig();
  }

  @RateLimit(10, 60)
  @Post("phone/firebase")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Save the phone proven by a Firebase ID token as verified" })
  phoneFirebase(@CurrentUser() user: AuthenticatedUser, @Body() dto: FirebasePhoneDto) {
    return this.authService.verifyFirebasePhone(user.id, dto.idToken);
  }

  @RateLimit(3, 60)
  @Post("email/send")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Email a 6-digit code to the account email" })
  emailSend(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.sendEmailCode(user.id);
  }

  @RateLimit(10, 60)
  @Post("email/verify")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Confirm the emailed code" })
  emailVerify(@CurrentUser() user: AuthenticatedUser, @Body() dto: EmailVerifyDto) {
    return this.authService.verifyEmailCode(user.id, dto.code);
  }

  @RateLimit(3, 60)
  @Post("phone/send")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Send an SMS verification code to a phone number (Twilio Verify)" })
  phoneSend(@CurrentUser() user: AuthenticatedUser, @Body() dto: PhoneSendDto) {
    return this.authService.sendPhoneCode(user.id, dto.phone);
  }

  @RateLimit(10, 60)
  @Post("phone/verify")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Confirm the SMS code; saves the phone on the account as verified" })
  phoneVerify(@CurrentUser() user: AuthenticatedUser, @Body() dto: PhoneVerifyDto) {
    return this.authService.verifyPhoneCode(user.id, dto.phone, dto.code);
  }

  @Post("sign-out-everywhere")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "End all sessions on every device; returns a fresh token for this one" })
  signOutEverywhere(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.signOutEverywhere(user.id);
  }

  @Get("sign-ins")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Recent sign-in attempts on my account (time, IP, browser)" })
  recentSignIns(@CurrentUser() user: AuthenticatedUser) {
    return this.signIns.recent(user.id);
  }

  @Get("me")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Current authenticated user profile" })
  @ApiOkResponse({ type: () => AuthUserDto })
  @ApiUnauthorizedResponse({ description: "Missing or invalid token" })
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.getProfile(user.id);
  }
}

@ApiTags("admin-security")
@ApiBearerAuth("access-token")
@Roles(DEFAULT_ROLES.ADMIN)
@Controller("admin/security")
export class SecurityAdminController {
  constructor(@Inject(SignInsService) private readonly signIns: SignInsService) {}

  @Get("suspicious")
  @ApiOperation({ summary: "Recent failed sign-ins and IPs with 5+ failures (last 24h)" })
  suspicious() {
    return this.signIns.suspicious(24);
  }
}
