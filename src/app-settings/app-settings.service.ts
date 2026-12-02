import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { PrismaService } from "../prisma/prisma.service.ts";

export const PHONE_PROVIDERS = ["twilio", "firebase", "off"] as const;
export type PhoneProvider = (typeof PHONE_PROVIDERS)[number];

export interface OtpSettings {
  phoneProvider: PhoneProvider;
  emailOtpEnabled: boolean;
  kycRequiredForWithdrawal: boolean;
}

/**
 * Admin-managed switches and integration settings stored as key/value rows.
 * A missing row falls back to the env default, so nothing changes until an
 * admin saves a value. Integration values (keys, URLs) come from env only.
 */
@Injectable()
export class AppSettingsService {

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  private get orm() {
    return this.prisma.client.orm.public.AppSetting;
  }

  // A missing table (migration not applied yet) must not break anything: use env values.
  private async get(key: string): Promise<string | undefined> {
    try {
      return (await this.orm.where({ key }).first())?.value;
    } catch {
      return undefined;
    }
  }

  private async set(key: string, value: string) {
    const row = await this.orm.where({ key }).first();
    if (row) await this.orm.where({ id: row.id }).update({ value });
    else await this.orm.create({ key, value });
  }

  async getAll(): Promise<OtpSettings> {
    const [provider, email, kyc] = await Promise.all([
      this.get("phoneProvider"),
      this.get("emailOtpEnabled"),
      this.get("kycRequiredForWithdrawal"),
    ]);
    return {
      phoneProvider: PHONE_PROVIDERS.includes(provider as PhoneProvider)
        ? (provider as PhoneProvider)
        : "twilio",
      emailOtpEnabled: email === "true",
      kycRequiredForWithdrawal:
        kyc !== undefined
          ? kyc === "true"
          : this.config.get("KYC_REQUIRED_FOR_WITHDRAWAL") === "true",
    };
  }

  async update(patch: Partial<OtpSettings>): Promise<OtpSettings> {
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) await this.set(k, String(v));
    }
    return this.getAll();
  }

  // ── Integration config (env only; admin cannot override) ─────

  value(key: string): string {
    return String(this.config.get(key) ?? "");
  }
}
