import { describe, expect, it } from "vitest";

import { forgetLiveSession, JwtAuthGuard } from "./jwt-auth.guard.ts";

function guardFor(payload: { sub: number; iat: number; roles: string[] }, user: { isActive: boolean; sessionsValidAfter: string | null } | null, dbRoles: string[]) {
  const reflector = { getAllAndOverride: () => false };
  const jwt = { verifyAsync: async () => payload };
  const config = { getOrThrow: () => "secret" };
  const prisma = { client: { orm: { public: { User: { where: () => ({ select: () => ({ first: async () => user }) }) } } } } };
  const roles = { getUserRoleNames: async () => dbRoles };
  const guard = new JwtAuthGuard(reflector as never, jwt as never, config as never, prisma as never, roles as never);
  const req: { headers: { authorization: string }; user?: { roles: string[] } } = { headers: { authorization: "Bearer t" } };
  const ctx = { getType: () => "http", getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => req }) };
  return { run: () => guard.canActivate(ctx as never), req };
}

describe("JwtAuthGuard live checks", () => {
  it("uses the roles in the database, not the ones in the token", async () => {
    forgetLiveSession(901);
    const g = guardFor({ sub: 901, iat: 2000, roles: ["admin"] }, { isActive: true, sessionsValidAfter: null }, ["user"]);
    await g.run();
    expect(g.req.user?.roles).toEqual(["user"]);
  });

  it("rejects a token issued before the sign-out-everywhere cutoff, accepts one issued after", async () => {
    forgetLiveSession(902);
    const cutoff = new Date(2_000_000).toISOString(); // 2000 seconds
    await expect(guardFor({ sub: 902, iat: 1999, roles: [] }, { isActive: true, sessionsValidAfter: cutoff }, []).run()).rejects.toThrow();
    forgetLiveSession(902);
    await expect(guardFor({ sub: 902, iat: 2000, roles: [] }, { isActive: true, sessionsValidAfter: cutoff }, []).run()).resolves.toBe(true);
  });

  it("rejects a deactivated or deleted user", async () => {
    forgetLiveSession(903);
    await expect(guardFor({ sub: 903, iat: 5, roles: [] }, { isActive: false, sessionsValidAfter: null }, []).run()).rejects.toThrow();
    forgetLiveSession(903);
    await expect(guardFor({ sub: 903, iat: 5, roles: [] }, null, []).run()).rejects.toThrow();
  });
});
