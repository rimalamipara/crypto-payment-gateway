/**
 * Whether administrators must have two-factor authentication on to use admin routes.
 * ADMIN_REQUIRE_2FA=true/false wins; unset means on in production and off elsewhere (so local dev still works).
 */
export function adminTwoFactorRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.ADMIN_REQUIRE_2FA ?? "").trim().toLowerCase();
  if (v) return ["1", "true", "yes", "on"].includes(v);
  return ["production", "prod"].includes((env.NODE_ENV ?? "").trim().toLowerCase());
}
