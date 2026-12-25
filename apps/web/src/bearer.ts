import { createHash, timingSafeEqual } from "node:crypto";

/** Vercel's docs ask for at least this many characters in a cron secret. */
const SECRET_MIN = 16;

const digest = (text: string) => createHash("sha256").update(text).digest();

/** Whether the request carries `Authorization: Bearer <secret>`. An unset or short secret lets nobody in. */
export function hasBearer(headers: Headers, secret: string | undefined): boolean {
  if (!secret || secret.length < SECRET_MIN) return false;
  return timingSafeEqual(digest(headers.get("authorization") ?? ""), digest(`Bearer ${secret}`));
}
