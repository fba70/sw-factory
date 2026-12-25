import type { Role } from "./actors";
import { decideSeatChange, normalizeEmail, type Seat } from "./seats";

export const OWNER_EMAIL_SETTING = "FACTORY_OWNER_EMAIL";

/** The user the owner's email signed in as. It moves when the operator names another owner. */
export type OwnerBinding = { userId: string; email: string };

export type SignInRefusal = { reason: "not_invited" } | { reason: "invite_expired" } | { reason: "owner_not_configured"; setting: typeof OWNER_EMAIL_SETTING };

export type SignInDecision =
  | { kind: "allow"; role: Role }
  | { kind: "bind"; role: "owner"; binding: OwnerBinding }
  | { kind: "join"; role: "member"; email: string; userId: string; atVersion: number }
  | { kind: "refuse"; refusal: SignInRefusal };

type Access = {
  /** An address the person proved they can read, by typing a code sent to it. */
  email: string;
  ownerEmail: string | undefined;
  /** The seat of `email`. */
  seat: Seat | null;
  now: Date;
};

export type SignInInput = Access & { userId: string; binding: OwnerBinding | null };

const OWNER_NOT_CONFIGURED: SignInRefusal = { reason: "owner_not_configured", setting: OWNER_EMAIL_SETTING };

const ownerOf = (setting: string | undefined): string | null => (setting === undefined ? null : normalizeEmail(setting));

/** The owner rule runs first, so an owner never enters on a seat. */
export function decideSignIn({ email, userId, ownerEmail, binding, seat, now }: SignInInput): SignInDecision {
  const owner = ownerOf(ownerEmail);
  if (owner === null) return { kind: "refuse", refusal: OWNER_NOT_CONFIGURED };
  if (normalizeEmail(email) === owner) {
    return binding?.userId === userId && binding.email === owner ? { kind: "allow", role: "owner" } : { kind: "bind", role: "owner", binding: { userId, email: owner } };
  }
  const decision = decideSeatChange(seat, { kind: "join", userId }, now);
  switch (decision.kind) {
    case "unchanged":
      return { kind: "allow", role: "member" };
    case "join":
      return { kind: "join", role: "member", email: decision.email, userId, atVersion: decision.atVersion };
    case "refuse":
      return { kind: "refuse", refusal: { reason: decision.reason } };
  }
}

/** Why no code is sent to this address, or null when it may sign in. Only the log says so: the page shows every address the same message. */
export function codeRefusal({ email, ownerEmail, seat, now }: Access): SignInRefusal | null {
  const owner = ownerOf(ownerEmail);
  if (owner === null) return OWNER_NOT_CONFIGURED;
  if (normalizeEmail(email) === owner || seat?.state === "active") return null;
  if (seat?.state !== "invited") return { reason: "not_invited" };
  return now < seat.expiresAt ? null : { reason: "invite_expired" };
}

export function describeRefusal(refusal: SignInRefusal): string {
  switch (refusal.reason) {
    case "not_invited":
      return "This email address has no access to this factory. Ask the owner for an invite.";
    case "invite_expired":
      return "This invite has expired. Invites last seven days. Ask the owner for a new one.";
    case "owner_not_configured":
      return `No owner is configured. Set ${refusal.setting} to the owner's email address.`;
  }
}
