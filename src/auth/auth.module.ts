import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { JwtModule } from "@nestjs/jwt";

import { RateLimitGuard } from "../common/rate-limit.ts";
import { JwtAuthGuard } from "../common/guards/jwt-auth.guard.ts";
import { RolesGuard } from "../common/guards/roles.guard.ts";
import { RolesModule } from "../roles/roles.module.ts";
import { AuthBootstrapService } from "./auth-bootstrap.service.ts";
import { AuthController, SecurityAdminController } from "./auth.controller.ts";
import { AuthService } from "./auth.service.ts";
import { SignInsService } from "./sign-ins.service.ts";

@Module({
  imports: [
    RolesModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>("jwt.secret"),
        signOptions: {
          expiresIn: config.get<string>("jwt.expiresIn", "1d") as `${number}d`,
        },
      }),
    }),
  ],
  controllers: [AuthController, SecurityAdminController],
  providers: [
    AuthService,
    SignInsService,
    AuthBootstrapService,
    // First, so abusive clients are cut off before any token or database work.
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}

