import { createHash, randomInt, timingSafeEqual } from "node:crypto";

export const OTP_TTL_MS = 10 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;

export const generateOtp = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

// Salted with the user id so equal codes for different users hash differently.
export const hashOtp = (userId: number, code: string) =>
  createHash("sha256").update(`${userId}:${code}`).digest("hex");

export function otpMatches(userId: number, code: string, hash: string) {
  const a = Buffer.from(hashOtp(userId, code));
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}
