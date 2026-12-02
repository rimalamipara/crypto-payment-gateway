import { Body, Controller, Get, Inject, Module, Param, ParseIntPipe, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";

import { DEFAULT_ROLES } from "../common/constants/roles.constants.ts";
import { CurrentUser } from "../common/decorators/current-user.decorator.ts";
import { Public } from "../common/decorators/public.decorator.ts";
import { Roles } from "../common/decorators/roles.decorator.ts";
import type { AuthenticatedUser } from "../common/interfaces/authenticated-user.interface.ts";
import { CreateTicketDto, FAQ, MessageDto, SupportService } from "./support.service.ts";

@ApiTags("support")
@Controller("support")
export class SupportController {
  constructor(@Inject(SupportService) private readonly support: SupportService) {}

  @Public()
  @Get("faq")
  @ApiOperation({ summary: "Frequently asked questions" })
  faq() {
    return FAQ;
  }

  @ApiBearerAuth("access-token")
  @Post("tickets")
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTicketDto) {
    return this.support.create(user.id, dto);
  }

  @ApiBearerAuth("access-token")
  @Get("tickets")
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.support.listMine(user.id);
  }

  @ApiBearerAuth("access-token")
  @Get("tickets/:id")
  get(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseIntPipe) id: number) {
    return this.support.get(id, user.id, false);
  }

  @ApiBearerAuth("access-token")
  @Post("tickets/:id/messages")
  reply(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseIntPipe) id: number, @Body() dto: MessageDto) {
    return this.support.reply(id, user.id, false, dto);
  }

  @ApiBearerAuth("access-token")
  @Post("tickets/:id/close")
  close(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseIntPipe) id: number) {
    return this.support.close(id, user.id, false);
  }
}

@ApiTags("admin-support")
@ApiBearerAuth("access-token")
@Roles(DEFAULT_ROLES.ADMIN)
@Controller("admin/support/tickets")
export class SupportAdminController {
  constructor(@Inject(SupportService) private readonly support: SupportService) {}

  @Get()
  list(@Query("status") status?: string) {
    return this.support.listAll(status);
  }

  @Get(":id")
  get(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseIntPipe) id: number) {
    return this.support.get(id, user.id, true);
  }

  @Post(":id/reply")
  reply(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseIntPipe) id: number, @Body() dto: MessageDto) {
    return this.support.reply(id, user.id, true, dto);
  }

  @Post(":id/close")
  close(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseIntPipe) id: number) {
    return this.support.close(id, user.id, true);
  }
}

@Module({
  controllers: [SupportController, SupportAdminController],
  providers: [SupportService],
})
export class SupportModule {}
