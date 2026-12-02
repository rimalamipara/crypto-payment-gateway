import { BadRequestException, Controller, Delete, Get, HttpCode, Inject, Injectable, Module, Param, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";

import { CurrentUser } from "../common/decorators/current-user.decorator.ts";
import type { AuthenticatedUser } from "../common/interfaces/authenticated-user.interface.ts";
import { GAME_KEYS } from "../game-settings/game-settings.constants.ts";
import { PrismaService } from "../prisma/prisma.service.ts";

@Injectable()
export class FavoritesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private get orm() {
    return this.prisma.client.orm.public.Favorite;
  }

  private check(game: string) {
    if (!(GAME_KEYS as readonly string[]).includes(game)) throw new BadRequestException("Unknown game");
  }

  async list(userId: number): Promise<string[]> {
    const rows = await this.orm.where({ userId }).all();
    return rows.map((r) => r.game);
  }

  /** Idempotent: starring twice is fine. */
  async add(userId: number, game: string) {
    this.check(game);
    if (!(await this.orm.where({ userId, game }).first())) {
      // A concurrent double-click can hit the unique index; the end state is the same.
      await this.orm.create({ userId, game }).catch(() => undefined);
    }
    return this.list(userId);
  }

  async remove(userId: number, game: string) {
    this.check(game);
    await this.orm.where({ userId, game }).delete();
    return this.list(userId);
  }
}

@ApiTags("favorites")
@ApiBearerAuth("access-token")
@Controller("favorites")
export class FavoritesController {
  constructor(@Inject(FavoritesService) private readonly favorites: FavoritesService) {}

  @Get()
  @ApiOperation({ summary: "My favorite game keys" })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.favorites.list(user.id);
  }

  @Put(":game")
  @HttpCode(200)
  add(@CurrentUser() user: AuthenticatedUser, @Param("game") game: string) {
    return this.favorites.add(user.id, game);
  }

  @Delete(":game")
  remove(@CurrentUser() user: AuthenticatedUser, @Param("game") game: string) {
    return this.favorites.remove(user.id, game);
  }
}

@Module({ controllers: [FavoritesController], providers: [FavoritesService] })
export class FavoritesModule {}
