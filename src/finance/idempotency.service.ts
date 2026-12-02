import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";

import { PrismaService } from "../prisma/prisma.service.ts";

/**
 * Optional `Idempotency-Key` for money-moving creates. The same key from the same user and
 * scope returns the first response instead of repeating the action. The unique index makes
 * the claim atomic, so two simultaneous retries cannot both run.
 * shortcut: keys are kept forever; add a cleanup job (e.g. delete rows older than 24h).
 */
@Injectable()
export class IdempotencyService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private get orm() {
    return this.prisma.client.orm.public.IdempotencyKey;
  }

  async run<T>(userId: number, scope: string, key: string | undefined, fn: () => Promise<T>): Promise<T> {
    if (!key) return fn();
    if (key.length < 8 || key.length > 100) throw new BadRequestException("Idempotency-Key must be 8-100 characters");

    try {
      await this.orm.create({ userId, scope, key, status: "pending" });
    } catch {
      const existing = await this.orm.where({ userId, scope, key }).first();
      if (existing?.status === "done" && existing.response) return JSON.parse(existing.response) as T;
      throw new ConflictException("A request with this Idempotency-Key is already in progress");
    }

    try {
      const result = await fn();
      await this.orm.where({ userId, scope, key }).update({ status: "done", response: JSON.stringify(result) });
      return result;
    } catch (error) {
      // Let the client retry with the same key after a failure.
      await this.orm.where({ userId, scope, key }).delete().catch(() => undefined);
      throw error;
    }
  }
}
