import { BadRequestException, Controller, Get, Inject, Module, Param, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";

import { DEFAULT_ROLES } from "../common/constants/roles.constants.ts";
import { Roles } from "../common/decorators/roles.decorator.ts";
import { ReportsService } from "./reports.service.ts";

@ApiTags("admin-reports")
@ApiBearerAuth("access-token")
@Roles(DEFAULT_ROLES.ADMIN)
@Controller("admin/reports")
export class ReportsController {
  constructor(@Inject(ReportsService) private readonly reports: ReportsService) {}

  @Get(":section")
  @ApiOperation({ summary: "One report: users, games, providers, performance, financial or support" })
  get(@Param("section") section: string, @Query("days") days?: string) {
    const n = days === undefined ? 30 : Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw new BadRequestException("days must be 1-365");
    return this.reports.section(section, n);
  }
}

@Module({ controllers: [ReportsController], providers: [ReportsService] })
export class ReportsModule {}
