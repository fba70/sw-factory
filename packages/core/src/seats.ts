export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const EMAIL_MAX = 200;
export const EMAIL = /^(?!\.)(?!.*\.\.)[a-z0-9_'+.-]*[a-z0-9_+-]@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

/** An email address in the one spelling seats and users are keyed by, or null when it is no address. */
export function normalizeEmail(email: string): string | null {
  const lowered = email.trim().toLowerCase();
  return lowered.length <= EMAIL_MAX && EMAIL.test(lowered) ? lowered : null;
}

export const SEAT_STATES = ["invited", "active", "removed"] as const;
export type SeatState = (typeof SEAT_STATES)[number];

/** One invited address. `version` is its stream's version, which every change to the seat is appended against. */
export type Seat =
  | { state: "invited"; email: string; expiresAt: Date; version: number }
  | { state: "active"; email: string; userId: string; version: number }
  | { state: "removed"; email: string; version: number };

export type SeatChange = InviteChange | JoinChange | RemoveChange;
type InviteChange = { kind: "invite"; email: string; ownerEmail: string | undefined };
type JoinChange = { kind: "join"; userId: string };
type RemoveChange = { kind: "remove" };

export type SeatRefusal = "is_owner" | "already_member" | "not_invited" | "invite_expired";

type Refuse<R extends SeatRefusal> = { kind: "refuse"; reason: R };

/** What each change can decide. A caller switches over exactly the outcomes its change has. */
export type SeatDecisions = {
  invite: { kind: "invite"; atVersion: number } | Refuse<"is_owner" | "already_member">;
  join: { kind: "join"; atVersion: number; email: string } | { kind: "unchanged" } | Refuse<"not_invited" | "invite_expired">;
  remove: { kind: "remove"; atVersion: number; was: "invited" | "member" } | { kind: "unchanged" } | Refuse<"not_invited">;
};
export type SeatDecision = SeatDecisions[keyof SeatDecisions];

export function decideSeatChange(seat: Seat | null, change: InviteChange, now: Date): SeatDecisions["invite"];
export function decideSeatChange(seat: Seat | null, change: JoinChange, now: Date): SeatDecisions["join"];
export function decideSeatChange(seat: Seat | null, change: RemoveChange, now: Date): SeatDecisions["remove"];
export function decideSeatChange(seat: Seat | null, change: SeatChange, now: Date): SeatDecision;
export function decideSeatChange(seat: Seat | null, change: SeatChange, now: Date): SeatDecision {
  switch (change.kind) {
    case "invite":
      return decideInvite(seat, change);
    case "join":
      return decideJoin(seat, change, now);
    case "remove":
      return decideRemove(seat);
  }
}

function decideInvite(seat: Seat | null, change: InviteChange): SeatDecisions["invite"] {
  const owner = change.ownerEmail === undefined ? null : normalizeEmail(change.ownerEmail);
  if (owner === change.email) return { kind: "refuse", reason: "is_owner" };
  return seat?.state === "active" ? { kind: "refuse", reason: "already_member" } : { kind: "invite", atVersion: seat?.version ?? 0 };
}

function decideJoin(seat: Seat | null, change: JoinChange, now: Date): SeatDecisions["join"] {
  if (seat?.state === "active" && seat.userId === change.userId) return { kind: "unchanged" };
  if (seat?.state !== "invited") return { kind: "refuse", reason: "not_invited" };
  return now < seat.expiresAt ? { kind: "join", atVersion: seat.version, email: seat.email } : { kind: "refuse", reason: "invite_expired" };
}

function decideRemove(seat: Seat | null): SeatDecisions["remove"] {
  if (seat === null) return { kind: "refuse", reason: "not_invited" };
  if (seat.state === "removed") return { kind: "unchanged" };
  return { kind: "remove", atVersion: seat.version, was: seat.state === "active" ? "member" : "invited" };
}
