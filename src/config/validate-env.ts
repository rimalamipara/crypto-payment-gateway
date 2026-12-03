/**
 * Fail fast on missing / weak secrets.
 * Production: JWT_SECRET must be at least 32 UTF-8 bytes (use ≥32 random bytes).
 */
export type EnvIssue = { key: string; message: string };

function isProduction(env: NodeJS.ProcessEnv): boolean {
  const n = (env.NODE_ENV ?? "").trim().toLowerCase();
  return n === "production" || n === "prod";
}

function isOxaSandbox(env: NodeJS.ProcessEnv): boolean {
  return ["1", "true", "yes", "on"].includes(
    (env.OXAPAY_SANDBOX ?? "true").trim().toLowerCase(),
  );
}

export function collectEnvIssues(
  env: NodeJS.ProcessEnv = process.env,
): EnvIssue[] {
  const issues: EnvIssue[] = [];
  const prod = isProduction(env);

  const jwt = (env.JWT_SECRET ?? "").trim();
  if (!jwt) {
    issues.push({
      key: "JWT_SECRET",
      message: "JWT_SECRET is required (no default)",
    });
  } else if (jwt === "dev-only-change-me") {
    issues.push({
      key: "JWT_SECRET",
      message:
        'JWT_SECRET must not be the insecure placeholder "dev-only-change-me"',
    });
  } else if (prod && Buffer.byteLength(jwt, "utf8") < 32) {
    issues.push({
      key: "JWT_SECRET",
      message:
        "JWT_SECRET must be at least 32 random bytes in production (utf8 length ≥ 32)",
    });
  } else if (!prod && Buffer.byteLength(jwt, "utf8") < 16) {
    issues.push({
      key: "JWT_SECRET",
      message:
        "JWT_SECRET is too short (minimum 16 characters outside production)",
    });
  }

  if (!(env.DATABASE_URL ?? "").trim()) {
    issues.push({
      key: "DATABASE_URL",
      message: "DATABASE_URL is required",
    });
  }

  if (prod && !isOxaSandbox(env)) {
    if (!(env.OXAPAY_MERCHANT_API_KEY ?? "").trim()) {
      issues.push({
        key: "OXAPAY_MERCHANT_API_KEY",
        message:
          "Required when NODE_ENV=production and OXAPAY_SANDBOX is false",
      });
    }
    if (!(env.OXAPAY_PAYOUT_API_KEY ?? "").trim()) {
      issues.push({
        key: "OXAPAY_PAYOUT_API_KEY",
        message:
          "Required when NODE_ENV=production and OXAPAY_SANDBOX is false",
      });
    }
  }

  return issues;
}

/** Throws if any required secret is missing or too weak. */
export function assertValidEnv(env: NodeJS.ProcessEnv = process.env): void {
  const issues = collectEnvIssues(env);
  if (issues.length === 0) return;
  const detail = issues.map((i) => `  - ${i.key}: ${i.message}`).join("\n");
  throw new Error(`Invalid environment configuration:\n${detail}`);
}

const unset = (env: NodeJS.ProcessEnv, key: string) => !(env[key] ?? "").trim();

/** Optional variables that are not set. The app still starts; each message says what stops working. */
export function collectEnvWarnings(env: NodeJS.ProcessEnv = process.env): EnvIssue[] {
  const prod = isProduction(env);
  const w: EnvIssue[] = [];
  const need = (key: string, message: string, when = true) => {
    if (when && unset(env, key)) w.push({ key, message });
  };
  need("APP_BASE_URL", "payment/payout webhook URLs cannot be built");
  need("OXAPAY_MERCHANT_API_KEY", "deposits (OxaPay invoices) will fail");
  need("OXAPAY_PAYOUT_API_KEY", "withdrawals (OxaPay payouts) will fail");
  need("OXAPAY_CALLBACK_URL", "OxaPay deposit webhook has no callback URL");
  need("OXAPAY_PAYOUT_CALLBACK_URL", "OxaPay payout webhook has no callback URL");
  need("ADMIN_EMAIL", "no default admin account will be created");
  need("ADMIN_PASSWORD", "no default admin account will be created");
  need("RESPONSE_ENC_PRIVATE_KEY", "a temporary encryption key is used and changes on every restart");
  need("REDIS_URL", "caching is off (admin stats and lobby are not cached)");
  need("SMTP_HOST", "email OTP / emails cannot be sent");
  need("SMTP_USER", "email OTP / emails cannot be sent");
  need("SMTP_PASS", "email OTP / emails cannot be sent");
  need("GOOGLE_CLIENT_ID", "Google sign-in is disabled");
  need("TWILIO_ACCOUNT_SID", "Twilio phone OTP is disabled");
  need("TWILIO_AUTH_TOKEN", "Twilio phone OTP is disabled");
  need("TWILIO_VERIFY_SERVICE_SID", "Twilio phone OTP is disabled");
  need("FIREBASE_PROJECT_ID", "Firebase phone OTP is disabled");
  need("CORS_ORIGINS", "any browser origin is allowed (set it in production)", prod);
  need("TRUST_PROXY", "set to 1 behind a proxy so HTTPS/HSTS detection works", prod);
  return w;
}
