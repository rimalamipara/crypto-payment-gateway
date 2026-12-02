import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Put,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { IsBoolean, IsString, MaxLength, MinLength } from "class-validator";

import { DEFAULT_ROLES } from "../common/constants/roles.constants.ts";
import { Roles } from "../common/decorators/roles.decorator.ts";
import { PrismaService } from "../prisma/prisma.service.ts";

class CreateAnnouncementDto {
  @IsString() @MinLength(3) @MaxLength(120)
  title!: string;

  @IsString() @MinLength(1) @MaxLength(2000)
  body!: string;
}

class SetActiveDto {
  @IsBoolean()
  active!: boolean;
}

// Explicit checks too: the dev runner (tsx) has no decorator metadata, so the global ValidationPipe is a no-op there.
function need(value: unknown, field: string, min: number, max: number): string {
  const v = typeof value === "string" ? value.trim() : "";
  if (v.length < min || v.length > max) throw new BadRequestException(`${field} must be ${min}-${max} characters`);
  return v;
}

@Injectable()
export class AnnouncementsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private get orm() {
    return this.prisma.client.orm.public.Announcement;
  }

  /** What users see: active ones, newest first. */
  listActive() {
    return this.orm
      .where({ active: true })
      .orderBy((a) => a.id.desc())
      .limit(20)
      .all();
  }

  listAll() {
    return this.orm
      .orderBy((a) => a.id.desc())
      .limit(200)
      .all();
  }

  create(dto: CreateAnnouncementDto) {
    return this.orm.create({ title: need(dto.title, "title", 3, 120), body: need(dto.body, "body", 1, 2000), active: true });
  }

  async setActive(id: number, active: boolean) {
    if (typeof active !== "boolean") throw new BadRequestException("active must be true or false");
    if (!(await this.orm.where({ id }).first())) throw new NotFoundException("Announcement not found");
    await this.orm.where({ id }).update({ active });
    return { ok: true };
  }

  async remove(id: number) {
    await this.orm.where({ id }).delete();
    return { ok: true };
  }
}

@ApiTags("announcements")
@ApiBearerAuth("access-token")
@Controller("announcements")
export class AnnouncementsController {
  constructor(@Inject(AnnouncementsService) private readonly svc: AnnouncementsService) {}

  @Get()
  @ApiOperation({ summary: "Active platform announcements, newest first" })
  list() {
    return this.svc.listActive();
  }
}

@ApiTags("admin-announcements")
@ApiBearerAuth("access-token")
@Roles(DEFAULT_ROLES.ADMIN)
@Controller("admin/announcements")
export class AnnouncementsAdminController {
  constructor(@Inject(AnnouncementsService) private readonly svc: AnnouncementsService) {}

  @Get()
  list() {
    return this.svc.listAll();
  }

  @Post()
  create(@Body() dto: CreateAnnouncementDto) {
    return this.svc.create(dto);
  }

  @Put(":id/active")
  @HttpCode(200)
  setActive(@Param("id", ParseIntPipe) id: number, @Body() dto: SetActiveDto) {
    return this.svc.setActive(id, dto.active);
  }

  @Delete(":id")
  remove(@Param("id", ParseIntPipe) id: number) {
    return this.svc.remove(id);
  }
}

@Module({
  controllers: [AnnouncementsController, AnnouncementsAdminController],
  providers: [AnnouncementsService],
})
export class AnnouncementsModule {}
