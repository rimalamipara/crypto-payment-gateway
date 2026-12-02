import { Body, Controller, Get, Global, Inject, Module, Param, ParseIntPipe, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";

import { DEFAULT_ROLES } from "../common/constants/roles.constants.ts";
import { CurrentUser } from "../common/decorators/current-user.decorator.ts";
import { Roles } from "../common/decorators/roles.decorator.ts";
import type { AuthenticatedUser } from "../common/interfaces/authenticated-user.interface.ts";
import { parseLimit, parsePage } from "../common/pagination.ts";
import { CreateDisputeDto, DisputesService, ResolveDisputeDto } from "./disputes.service.ts";
import { IdempotencyService } from "./idempotency.service.ts";
import { ReconciliationService } from "./reconciliation.service.ts";

@ApiTags("disputes")
@ApiBearerAuth("access-token")
@Controller("disputes")
export class DisputesController {
  constructor(@Inject(DisputesService) private readonly disputes: DisputesService) {}

  @Post()
  @ApiOperation({ summary: "Open a dispute about one of my payments or payouts" })
  open(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateDisputeDto) {
    return this.disputes.open(user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: "My disputes" })
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.disputes.listMine(user.id);
  }
}

@ApiTags("admin-finance")
@ApiBearerAuth("access-token")
@Roles(DEFAULT_ROLES.ADMIN)
@Controller("admin")
export class FinanceAdminController {
  constructor(
    @Inject(DisputesService) private readonly disputes: DisputesService,
    @Inject(ReconciliationService) private readonly reconciliation: ReconciliationService,
  ) {}

  @Get("disputes")
  list(@Query("status") status?: string) {
    return this.disputes.listAll(status);
  }

  @Post("disputes/:id/refund")
  @ApiOperation({ summary: "Refund a dispute to the player's wallet (once; amount capped at the item's amount)" })
  refund(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseIntPipe) id: number, @Body() dto: ResolveDisputeDto) {
    return this.disputes.refund(id, user.id, dto);
  }

  @Post("disputes/:id/reject")
  reject(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseIntPipe) id: number, @Body() dto: ResolveDisputeDto) {
    return this.disputes.reject(id, user.id, dto);
  }

  @Get("reconciliation")
  @ApiOperation({ summary: "Compare wallet balances with the ledger and the payment/payout records" })
  report() {
    return this.reconciliation.report();
  }

  @Get("ledger")
  @ApiOperation({ summary: "Browse the immutable ledger (filter by userId and type)" })
  ledger(
    @Query("userId") userId?: string,
    @Query("type") type?: string,
    @Query("page") page?: string,
    @Query("limit") limit?: string,
  ) {
    return this.reconciliation.ledger({
      userId: userId ? Number(userId) || undefined : undefined,
      type: type || undefined,
      page: parsePage(page),
      limit: parseLimit(limit, 50),
    });
  }
}

/** Global so the payments and payouts controllers can use IdempotencyService without module wiring. */
@Global()
@Module({
  controllers: [DisputesController, FinanceAdminController],
  providers: [DisputesService, ReconciliationService, IdempotencyService],
  exports: [IdempotencyService],
})
export class FinanceModule {}
