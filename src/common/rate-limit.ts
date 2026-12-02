import { type CanActivate, type ExecutionContext, HttpException, HttpStatus, Inject, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";

/**
 * Fixed-window counter per key. In memory, so it counts per API process.
 * shortcut: not shared between instances, move to Redis (CacheService) if the API scales out.
 */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  /** Counts one hit. Returns seconds to wait when over the limit, else 0. */
  hit(key: string, limit: number, windowSec: number, now = Date.now()): number {
    const cur = this.hits.get(key);
    if (!cur || cur.resetAt <= now) {
      this.prune(now);
      this.hits.set(key, { count: 1, resetAt: now + windowSec * 1000 });
      return 0;
    }
    cur.count += 1;
    return cur.count > limit ? Math.ceil((cur.resetAt - now) / 1000) : 0;
  }

  /** Seconds left on a block, without counting a hit. */
  blockedFor(key: string, limit: number, now = Date.now()): number {
    const cur = this.hits.get(key);
    return cur && cur.resetAt > now && cur.count >= limit ? Math.ceil((cur.resetAt - now) / 1000) : 0;
  }

  reset(key: string): void {
    this.hits.delete(key);
  }

  private prune(now: number): void {
    if (this.hits.size < 20_000) return;
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }
}

/** Shared by the guard and by login lockouts. */
export const limiter = new RateLimiter();

export const RATE_LIMIT_KEY = "rateLimit";
export const RateLimit = (limit: number, windowSec: number) => SetMetadata(RATE_LIMIT_KEY, { limit, windowSec });

/** Every HTTP route gets this per client IP unless it sets its own @RateLimit. */
const DEFAULT_LIMIT = { limit: 600, windowSec: 60 };

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== "http") return true;
    const own = this.reflector.getAllAndOverride<{ limit: number; windowSec: number } | undefined>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const { limit, windowSec } = own ?? DEFAULT_LIMIT;
    const req = context.switchToHttp().getRequest<{ ip?: string; route?: { path?: string }; method: string }>();
    const key = `${own ? `${req.method} ${req.route?.path ?? ""}` : "all"}|${req.ip ?? "?"}`;
    const wait = limiter.hit(key, limit, windowSec);
    if (wait > 0) throw tooMany(wait);
    return true;
  }
}

export function tooMany(waitSec: number): HttpException {
  return new HttpException(`Too many attempts. Try again in ${waitSec} seconds.`, HttpStatus.TOO_MANY_REQUESTS);
}
