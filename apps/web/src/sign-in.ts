import { createHash } from "node:crypto";
import { normalizeEmail } from "@factory/core";
import { type Db, type RateLimit, withinLimits } from "@factory/db";
import { APIError } from "better-auth/api";
import { type Auth, isRefusalReason } from "./auth";

const WINDOW_MS = 15 * 60_000;

/** A code allows three tries, so these bound the guesses one address can receive to 15 in a window. */
export const SIGN_IN_LIMITS = { codesPerEmail: 5, codesPerClient: 20, triesPerEmail: 15, triesPerClient: 60 } as const;

export const WAIT_MINUTES = WINDOW_MS / 60_000;

/** One IPv6 client holds a whole /64, so its addresses count as one. */
export function clientKey(headers: Headers): string {
  const address = headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip")?.trim() || "unknown";
  if (!address.includes(":") || address.includes(".")) return address;
  const [head = "", tail] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? [] : Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0");
  return `${[...left, ...zeros, ...right].slice(0, 4).map((part) => part.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

const hashed = (text: string) => createHash("sha256").update(text).digest("hex");
const limit = (use: string, who: string, max: number): RateLimit => ({ key: `${use}:${hashed(who)}`, max, windowMs: WINDOW_MS });

export type CodeRequest = "requested" | "bad_email" | "limited";

/** Answers the same for an address with access and one without. Whether a code goes out is decided after the answer, in `createAuth`. */
export async function requestCode(auth: Auth, db: Db, input: { email: string; headers: Headers }): Promise<CodeRequest> {
  const email = normalizeEmail(input.email);
  if (email === null) return "bad_email";
  const allowed = await withinLimits(db, [limit("code-email", email, SIGN_IN_LIMITS.codesPerEmail), limit("code-client", clientKey(input.headers), SIGN_IN_LIMITS.codesPerClient)]);
  if (!allowed) return "limited";
  await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
  return "requested";
}

export type CodeSignIn = { kind: "signed_in" } | { kind: "refused"; reason: string } | { kind: "wrong_code" | "expired" | "spent" | "limited" };

export async function signInWithCode(auth: Auth, db: Db, input: { email: string; code: string; headers: Headers }): Promise<CodeSignIn> {
  const email = normalizeEmail(input.email);
  const otp = input.code.replace(/\s/g, "");
  if (email === null || !/^\d{6}$/.test(otp)) return { kind: "wrong_code" };
  const allowed = await withinLimits(db, [limit("try-email", email, SIGN_IN_LIMITS.triesPerEmail), limit("try-client", clientKey(input.headers), SIGN_IN_LIMITS.triesPerClient)]);
  if (!allowed) return { kind: "limited" };
  try {
    await auth.api.signInEmailOTP({ body: { email, otp }, headers: input.headers });
    return { kind: "signed_in" };
  } catch (error) {
    if (!(error instanceof APIError)) throw error;
    const code = error.body?.code;
    if (code === "INVALID_OTP") return { kind: "wrong_code" };
    if (code === "OTP_EXPIRED") return { kind: "expired" };
    if (code === "TOO_MANY_ATTEMPTS") return { kind: "spent" };
    if (isRefusalReason(code)) return { kind: "refused", reason: code };
    throw error;
  }
}
