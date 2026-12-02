import { afterEach, describe, expect, it } from "vitest";

import { adminTwoFactorRequired } from "../admin-2fa.ts";
import { RolesGuard } from "./roles.guard.ts";

function run(required: string[], user: { roles: string[]; twoFactorEnabled?: boolean }) {
  const reflector = { getAllAndOverride: () => required };
  const ctx = { getType: () => "http", getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ user }) }) };
  return new RolesGuard(reflector as never).canActivate(ctx as never);
}

describe("adminTwoFactorRequired", () => {
  it("defaults to on in production only, and an explicit value wins", () => {
    expect(adminTwoFactorRequired({ NODE_ENV: "production" })).toBe(true);
    expect(adminTwoFactorRequired({ NODE_ENV: "development" })).toBe(false);
    expect(adminTwoFactorRequired({})).toBe(false);
    expect(adminTwoFactorRequired({ NODE_ENV: "production", ADMIN_REQUIRE_2FA: "false" })).toBe(false);
    expect(adminTwoFactorRequired({ NODE_ENV: "development", ADMIN_REQUIRE_2FA: "true" })).toBe(true);
  });
});

describe("RolesGuard admin two-factor rule", () => {
  const saved = process.env.ADMIN_REQUIRE_2FA;
  afterEach(() => {
    if (saved === undefined) delete process.env.ADMIN_REQUIRE_2FA;
    else process.env.ADMIN_REQUIRE_2FA = saved;
  });

  it("blocks an admin without 2FA on admin routes when required, lets one with 2FA in", () => {
    process.env.ADMIN_REQUIRE_2FA = "true";
    expect(() => run(["admin"], { roles: ["admin"], twoFactorEnabled: false })).toThrow(/two-factor/i);
    expect(run(["admin"], { roles: ["admin"], twoFactorEnabled: true })).toBe(true);
  });

  it("does nothing when not required, and never affects routes that are not admin-only", () => {
    process.env.ADMIN_REQUIRE_2FA = "false";
    expect(run(["admin"], { roles: ["admin"], twoFactorEnabled: false })).toBe(true);
    process.env.ADMIN_REQUIRE_2FA = "true";
    expect(run(["support"], { roles: ["support"], twoFactorEnabled: false })).toBe(true);
    expect(() => run(["admin"], { roles: ["user"], twoFactorEnabled: true })).toThrow(/Requires one of roles/);
  });
});
