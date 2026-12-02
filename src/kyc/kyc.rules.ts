export const MIN_AGE = 18;

/** True if `dob` (YYYY-MM-DD) is a real date and the person is at least MIN_AGE on `now`. */
export function isAdult(dob: string, now = new Date()): boolean {
  const d = new Date(`${dob}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== dob) return false;
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - MIN_AGE);
  return d <= cutoff;
}

const DATA_IMAGE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_IMAGE_CHARS = 1_400_000;

/** An uploaded photo (small base64 data URL) or an https link. The DB stores whatever passes here. */
export function isValidKycImage(value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (value.startsWith("https://")) return value.length <= 500;
  return value.length <= MAX_IMAGE_CHARS && DATA_IMAGE.test(value);
}
