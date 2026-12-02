import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { IsIn, IsInt, IsNumber, IsOptional, IsString, MaxLength, MinLength, Min } from "class-validator";

import { NOTIFICATION_TYPE, NotificationsService } from "../notifications/notifications.service.ts";
import { PrismaService } from "../prisma/prisma.service.ts";
import { WALLET_TX_TYPE } from "../wallet/constants/wallet-tx-type.ts";
import { atomicWalletMove } from "../wallet/wallet.atomic.ts";
import { normalizeUsd } from "../wallet/wallet.math.ts";

export const DISPUTE_KINDS = ["payment", "payout"] as const;

export class CreateDisputeDto {
  @IsIn(DISPUTE_KINDS)
  kind!: "payment" | "payout";

  @IsInt() @Min(1)
  refId!: number;

  @IsString() @MinLength(5) @MaxLength(2000)
  reason!: string;
}

export class ResolveDisputeDto {
  /** Refund only: defaults to the full amount of the payment/payout, never more. */
  @IsOptional() @IsNumber() @Min(0.01)
  amountUsd?: number;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string;
}

function alreadyProcessed(error: unknown): boolean {
  return error instanceof Error && error.message.includes("WalletTransaction_once_per_ref");
}

@Injectable()
export class DisputesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {}

  private get orm() {
    return this.prisma.client.orm.public;
  }

  /** Amount and owner of the thing being disputed. */
  private async target(kind: string, refId: number): Promise<{ userId: number; amountUsd: string } | null> {
    if (kind === "payment") {
      const p = await this.orm.Payment.where({ id: refId }).first();
      return p ? { userId: p.userId, amountUsd: String(p.amount) } : null;
    }
    if (kind === "payout") {
      const p = await this.orm.Payout.where({ id: refId }).first();
      return p ? { userId: p.userId, amountUsd: String(p.amountUsd) } : null;
    }
    return null;
  }

  async open(userId: number, dto: CreateDisputeDto) {
    if (!(DISPUTE_KINDS as readonly string[]).includes(dto.kind)) throw new BadRequestException("kind must be payment or payout");
    const reason = typeof dto.reason === "string" ? dto.reason.trim() : "";
    if (reason.length < 5 || reason.length > 2000) throw new BadRequestException("reason must be 5-2000 characters");
    if (!Number.isInteger(dto.refId) || dto.refId < 1) throw new BadRequestException("refId must be a positive integer");

    const target = await this.target(dto.kind, dto.refId);
    // 404 for someone else's record too, so ids cannot be probed.
    if (!target || target.userId !== userId) throw new NotFoundException(`${dto.kind} not found`);

    try {
      return await this.orm.Dispute.create({ userId, kind: dto.kind, refId: dto.refId, reason, status: "open" });
    } catch {
      throw new BadRequestException("There is already an open dispute for this item");
    }
  }

  listMine(userId: number) {
    return this.orm.Dispute.where({ userId })
      .orderBy((d) => d.id.desc())
      .all();
  }

  listAll(status?: string) {
    const q = status ? this.orm.Dispute.where({ status }) : this.orm.Dispute;
    return q
      .orderBy((d) => d.id.desc())
      .limit(200)
      .all();
  }

  /** Credits the player's wallet once for this dispute (the ledger refuses a second credit). */
  async refund(disputeId: number, adminId: number, dto: ResolveDisputeDto) {
    const dispute = await this.orm.Dispute.where({ id: disputeId }).first();
    if (!dispute) throw new NotFoundException("Dispute not found");
    if (dispute.status !== "open") throw new BadRequestException(`Dispute is already ${dispute.status}`);

    const target = await this.target(dispute.kind, dispute.refId);
    if (!target) throw new NotFoundException("Disputed record no longer exists");

    const amount = normalizeUsd(dto.amountUsd ?? target.amountUsd);
    if (Number(amount) <= 0 || Number(amount) > Number(target.amountUsd)) {
      throw new BadRequestException(`Refund must be between 0.01 and ${target.amountUsd} USD`);
    }

    // Make sure the wallet exists before the guarded credit.
    if (!(await this.orm.Wallet.where({ userId: dispute.userId }).first())) {
      await this.orm.Wallet.create({ userId: dispute.userId, balanceUsd: "0", vaultUsd: "0", currency: "USD" });
    }
    try {
      const moved = await atomicWalletMove({
        userId: dispute.userId,
        balanceDelta: amount,
        type: WALLET_TX_TYPE.CREDIT_REFUND,
        amountUsd: amount,
        referenceType: "dispute",
        referenceId: dispute.id,
        description: `Refund for dispute #${dispute.id} (${dispute.kind} #${dispute.refId})`,
      });
      if (!moved) throw new BadRequestException("Wallet not found");
    } catch (error) {
      // A previous attempt already credited this dispute but crashed before closing it: just finish.
      if (!alreadyProcessed(error)) throw error;
    }

    await this.orm.Dispute.where({ id: dispute.id }).update({
      status: "refunded",
      refundUsd: amount,
      note: dto.note?.trim() || null,
      resolvedBy: adminId,
      resolvedAt: new Date().toISOString(),
    });
    await this.notifications.notify(
      dispute.userId,
      NOTIFICATION_TYPE.SUPPORT,
      "Dispute refunded",
      `${amount} USD was credited to your wallet for dispute #${dispute.id}.`,
    );
    return this.orm.Dispute.where({ id: dispute.id }).first();
  }

  async reject(disputeId: number, adminId: number, dto: ResolveDisputeDto) {
    const dispute = await this.orm.Dispute.where({ id: disputeId }).first();
    if (!dispute) throw new NotFoundException("Dispute not found");
    if (dispute.status !== "open") throw new BadRequestException(`Dispute is already ${dispute.status}`);
    await this.orm.Dispute.where({ id: dispute.id }).update({
      status: "rejected",
      note: dto.note?.trim() || null,
      resolvedBy: adminId,
      resolvedAt: new Date().toISOString(),
    });
    await this.notifications.notify(
      dispute.userId,
      NOTIFICATION_TYPE.SUPPORT,
      "Dispute closed",
      `Your dispute #${dispute.id} was reviewed and closed without a refund.`,
    );
    return this.orm.Dispute.where({ id: dispute.id }).first();
  }
}
