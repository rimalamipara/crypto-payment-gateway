import { afterEach, describe, expect, it, vi } from "vitest";

import { checkSmsVerification, startSmsVerification } from "./twilio-verify.ts";

const cfg = { accountSid: "AC1", authToken: "tok", serviceSid: "VA1" };

function mockFetch(ok: boolean, body: object) {
  const fn = vi.fn().mockResolvedValue({ ok, json: async () => body });
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("twilio verify", () => {
  it("starts an sms verification with basic auth", async () => {
    const fn = mockFetch(true, { status: "pending" });
    expect(await startSmsVerification(cfg, "+919876543210")).toBe(true);
    const [url, init] = fn.mock.calls[0];
    expect(url).toBe("https://verify.twilio.com/v2/Services/VA1/Verifications");
    expect(init.headers.Authorization).toBe(`Basic ${Buffer.from("AC1:tok").toString("base64")}`);
    expect(init.body.get("Channel")).toBe("sms");
  });

  it("approves only on status approved", async () => {
    mockFetch(true, { status: "approved" });
    expect(await checkSmsVerification(cfg, "+919876543210", "123456")).toBe(true);
    mockFetch(true, { status: "pending" });
    expect(await checkSmsVerification(cfg, "+919876543210", "000000")).toBe(false);
    mockFetch(false, {});
    expect(await checkSmsVerification(cfg, "+919876543210", "123456")).toBe(false);
  });
});
