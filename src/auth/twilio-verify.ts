export interface TwilioVerifyConfig {
  accountSid: string;
  authToken: string;
  serviceSid: string;
}

async function call(cfg: TwilioVerifyConfig, path: string, body: Record<string, string>) {
  const res = await fetch(`https://verify.twilio.com/v2/Services/${cfg.serviceSid}/${path}`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${cfg.accountSid}:${cfg.authToken}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(body),
  });
  const json = (await res.json().catch(() => ({}))) as { status?: string };
  return { ok: res.ok, status: json.status };
}

export async function startSmsVerification(cfg: TwilioVerifyConfig, phone: string) {
  return (await call(cfg, "Verifications", { To: phone, Channel: "sms" })).ok;
}

/** True only when Twilio reports the code approved. */
export async function checkSmsVerification(cfg: TwilioVerifyConfig, phone: string, code: string) {
  const r = await call(cfg, "VerificationCheck", { To: phone, Code: code });
  return r.ok && r.status === "approved";
}
