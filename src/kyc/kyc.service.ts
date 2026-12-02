import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { OnModuleDestroy, OnModuleInit } from "@nestjs/common";

import { AppSettingsService } from "../app-settings/app-settings.service.ts";
import { NOTIFICATION_TYPE, NotificationsService } from "../notifications/notifications.service.ts";
import { PrismaService } from "../prisma/prisma.service.ts";
import { pgQuery } from "../wallet/wallet.atomic.ts";
import type { SubmitKycDto } from "./dto/kyc.dto.ts";
import { isAdult, isValidKycImage } from "./kyc.rules.ts";

/** Everything except the three images. */
const LIGHT_COLUMNS = [
  "id", "userId", "status", "fullName", "dateOfBirth", "country", "docType", "docNumber",
  "rejectReason", "reviewedBy", "reviewedAt", "createdAt", "updatedAt",
] as const;

@Injectable()
export class KycService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(KycService.name);
  private purgeTimer?: ReturnType<typeof setInterval>;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(AppSettingsService) private readonly settings: AppSettingsService,
  ) {}

  onModuleInit(): void {
    if (this.retentionDays() <= 0) return;
    const run = () => void this.purgeOldPhotos().catch((err) => this.logger.warn(`KYC photo purge failed: ${String(err)}`));
    run();
    this.purgeTimer = setInterval(run, 60 * 60 * 1000);
    this.purgeTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.purgeTimer);
  }

  /** Days to keep ID photos after a decision. 0 turns the purge off. Default 30. */
  private retentionDays(): number {
    const n = Number(this.config.get("KYC_PHOTO_RETENTION_DAYS") ?? 30);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  /** Blanks the photos of decided submissions older than the retention period. The record and decision stay. */
  async purgeOldPhotos(): Promise<number> {
    const days = this.retentionDays();
    if (days <= 0) return 0;
    const rows = await pgQuery<{ id: number }>(
      `UPDATE "Kyc" SET "docFrontUrl" = '', "docBackUrl" = NULL, "selfieUrl" = ''
        WHERE status IN ('approved','rejected') AND "reviewedAt" < now() - make_interval(days => $1)
          AND ("docFrontUrl" <> '' OR "selfieUrl" <> '' OR "docBackUrl" IS NOT NULL)
        RETURNING id`,
      [days],
    );
    if (rows.length) this.logger.log(`Deleted ID photos of ${rows.length} reviewed KYC submission(s)`);
    return rows.length;
  }

  private get kyc() {
    return this.prisma.client.orm.public.Kyc;
  }

  async getMine(userId: number) {
    const row = await this.kyc.where({ userId }).select(...LIGHT_COLUMNS).first();
    return row ?? { status: "none" };
  }

  async submit(userId: number, dto: SubmitKycDto) {
    for (const [name, value] of [["docFrontUrl", dto.docFrontUrl], ["selfieUrl", dto.selfieUrl]] as const) {
      if (!isValidKycImage(value)) throw new BadRequestException(`${name} must be a JPEG/PNG/WebP image up to about 1 MB`);
    }
    if (dto.docBackUrl !== undefined && !isValidKycImage(dto.docBackUrl)) {
      throw new BadRequestException("docBackUrl must be a JPEG/PNG/WebP image up to about 1 MB");
    }
    if (!isAdult(dto.dateOfBirth)) {
      throw new BadRequestException("You must be at least 18 years old");
    }
    const existing = await this.kyc.where({ userId }).first();
    if (existing && existing.status !== "rejected") {
      throw new ConflictException(`KYC already ${existing.status}`);
    }
    const data = {
      ...dto,
      docBackUrl: dto.docBackUrl ?? null,
      status: "pending",
      rejectReason: null,
      reviewedBy: null,
      reviewedAt: null,
    };
    if (existing) await this.kyc.where({ id: existing.id }).update(data);
    else await this.kyc.create({ userId, ...data });
    return this.getMine(userId);
  }

  /** List without the images (they are large): use getForReview for one submission. */
  async listByStatus(status: string, limit = 100) {
    return this.kyc
      .where({ status })
      .select(...LIGHT_COLUMNS)
      .orderBy((k) => k.id.asc())
      .limit(limit)
      .all();
  }

  async getForReview(id: number) {
    const row = await this.kyc.where({ id }).first();
    if (!row) throw new NotFoundException("KYC submission not found");
    return row;
  }

  async review(id: number, reviewerId: number, approve: boolean, reason?: string) {
    const row = await this.kyc.where({ id }).first();
    if (!row) throw new NotFoundException("KYC submission not found");
    if (row.status !== "pending") throw new ConflictException(`KYC already ${row.status}`);
    await this.kyc.where({ id }).update({
      status: approve ? "approved" : "rejected",
      rejectReason: approve ? null : (reason ?? null),
      reviewedBy: reviewerId,
      reviewedAt: new Date().toISOString(),
    });
    await this.notifications.notify(
      row.userId,
      NOTIFICATION_TYPE.KYC,
      approve ? "Identity verified" : "Verification rejected",
      approve ? "Your KYC was approved." : `Your KYC was rejected: ${reason ?? "see support"}`,
    );
    return this.kyc.where({ id }).first();
  }

  /** Admin setting (falls back to KYC_REQUIRED_FOR_WITHDRAWAL env; default off). */
  async assertWithdrawalAllowed(userId: number) {
    if (!(await this.settings.getAll()).kycRequiredForWithdrawal) return;
    const row = await this.kyc.where({ userId }).select("status").first();
    if (row?.status !== "approved") {
      throw new ForbiddenException("Identity verification (KYC) is required to withdraw");
    }
  }
}
