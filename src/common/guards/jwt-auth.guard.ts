import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";

import { PrismaService } from "../../prisma/prisma.service.ts";
import { RolesService } from "../../roles/roles.service.ts";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator.ts";
import type { AuthenticatedUser } from "../interfaces/authenticated-user.interface.ts";

interface JwtPayload {
  sub: number;
  email: string;
  roles: string[];
  iat?: number;
}

type Live = { roles: string[]; validAfterSec: number; twoFactorEnabled: boolean } | null;
const LIVE_TTL_MS = 30_000;
const liveCache = new Map<number, { at: number; value: Live }>();

/** Forget a user's cached status so a change (sign out everywhere) applies at once on this process. */
export function forgetLiveSession(userId: number): void {
  liveCache.delete(userId);
}

async function cached(userId: number, load: () => Promise<Live>): Promise<Live> {
  const hit = liveCache.get(userId);
  if (hit && Date.now() - hit.at < LIVE_TTL_MS) return hit.value;
  const value = await load();
  if (liveCache.size > 20_000) liveCache.clear();
  liveCache.set(userId, { at: Date.now(), value });
  return value;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RolesService) private readonly rolesService: RolesService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Socket.IO auth is handled in PokerGateway handshake.
    if (context.getType() === "ws") {
      return true;
    }

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      headers: { authorization?: string };
      user?: AuthenticatedUser;
    }>();

    const token = this.extractBearerToken(request.headers.authorization);
    if (!token) {
      throw new UnauthorizedException("Missing or invalid authorization token");
    }

    try {
      const secret = this.configService.getOrThrow<string>("jwt.secret");
      const payload = await this.jwtService.verifyAsync<JwtPayload>(token, {
        secret,
      });

      // The token is only proof of who signed in. Status, roles and the sign-out-everywhere cutoff are
      // read fresh (cached 30s per process, so not a query per request): a demoted admin or revoked session stops quickly.
      const live = await cached(payload.sub, async () => {
        const u = await this.prisma.client.orm.public.User.where({ id: payload.sub })
          .select("isActive", "sessionsValidAfter", "twoFactorEnabled")
          .first();
        if (!u?.isActive) return null;
        return {
          roles: await this.rolesService.getUserRoleNames(payload.sub),
          twoFactorEnabled: !!u.twoFactorEnabled,
          validAfterSec: u.sessionsValidAfter ? Math.floor(new Date(u.sessionsValidAfter).getTime() / 1000) : 0,
        };
      });
      if (!live) throw new UnauthorizedException("User not found or inactive");
      if ((payload.iat ?? 0) < live.validAfterSec) throw new UnauthorizedException("Session ended, sign in again");

      request.user = {
        id: payload.sub,
        email: payload.email,
        roles: live.roles,
        twoFactorEnabled: live.twoFactorEnabled,
      };
      return true;
    } catch {
      throw new UnauthorizedException("Invalid or expired token");
    }
  }

  private extractBearerToken(authorization?: string): string | null {
    if (!authorization) {
      return null;
    }
    const [type, token] = authorization.split(" ");
    return type === "Bearer" && token ? token : null;
  }
}
