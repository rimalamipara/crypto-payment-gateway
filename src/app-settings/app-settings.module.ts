import {
  Body,
  Controller,
  Get,
  Global,
  Inject,
  Module,
  Put,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { IsBoolean, IsIn, IsOptional } from "class-validator";

import { DEFAULT_ROLES } from "../common/constants/roles.constants.ts";
import { Public } from "../common/decorators/public.decorator.ts";
import { Roles } from "../common/decorators/roles.decorator.ts";
import {
  AppSettingsService,
  PHONE_PROVIDERS,
  type PhoneProvider,
} from "./app-settings.service.ts";

class UpdateSettingsDto {
  @IsOptional() @IsIn(PHONE_PROVIDERS)
  phoneProvider?: PhoneProvider;

  @IsOptional() @IsBoolean()
  emailOtpEnabled?: boolean;

  @IsOptional() @IsBoolean()
  kycRequiredForWithdrawal?: boolean;
}

@ApiTags("admin-settings")
@ApiBearerAuth("access-token")
@Roles(DEFAULT_ROLES.ADMIN)
@Controller("admin/settings")
export class AppSettingsAdminController {
  constructor(@Inject(AppSettingsService) private readonly settings: AppSettingsService) {}

  @Get()
  @ApiOperation({ summary: "Phone OTP provider, email OTP and KYC-for-withdrawal switches" })
  get() {
    return this.settings.getAll();
  }

  @Put()
  @ApiOperation({ summary: "Update any of the settings" })
  update(@Body() dto: UpdateSettingsDto) {
    return this.settings.update(dto);
  }
}

/** Non-secret values the frontends need at runtime instead of baked-in VITE_* vars. */
@ApiTags("config")
@Controller("config")
export class PublicConfigController {
  constructor(@Inject(AppSettingsService) private readonly settings: AppSettingsService) {}

  @Public()
  @Get()
  get() {
    const v = (k: string) => this.settings.value(k);
    return {
      googleClientId: v("google.clientId"),
      firebase: {
        apiKey: v("firebase.apiKey"),
        authDomain: v("firebase.authDomain"),
        projectId: v("firebase.projectId"),
        appId: v("firebase.appId"),
      },
    };
  }
}

@Global()
@Module({
  controllers: [AppSettingsAdminController, PublicConfigController],
  providers: [AppSettingsService],
  exports: [AppSettingsService],
})
export class AppSettingsModule {}
