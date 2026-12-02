import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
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
import { Public } from "../common/decorators/public.decorator.ts";
import { RateLimit } from "../common/rate-limit.ts";
import type { AuthenticatedUser } from "../common/interfaces/authenticated-user.interface.ts";
import { AuthService } from "./auth.service.ts";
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

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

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
  login(@Body() dto: LoginDto, @Req() req: { ip?: string }) {
    return this.authService.login(dto, req.ip);
  }

  @Public()
  @RateLimit(10, 60)
  @Post("google")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Login/register with a Google ID token" })
  @ApiOkResponse({ type: () => AuthTokensResponseDto })
  google(@Body() dto: GoogleLoginDto) {
    return this.authService.loginWithGoogle(dto.idToken);
  }

  @Public()
  @RateLimit(10, 60)
  @Post("2fa/login")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Complete login with the TOTP code after a twoFactorRequired response" })
  @ApiOkResponse({ type: () => AuthTokensResponseDto })
  twoFactorLogin(@Body() dto: TwoFactorLoginDto) {
    return this.authService.loginWithTwoFactor(dto.twoFactorToken, dto.code);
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

  @Get("me")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Current authenticated user profile" })
  @ApiOkResponse({ type: () => AuthUserDto })
  @ApiUnauthorizedResponse({ description: "Missing or invalid token" })
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.getProfile(user.id);
  }
}
