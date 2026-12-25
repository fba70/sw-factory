import { describe, expect, test } from "@factory/testing/test";
import { decideSeatChange, normalizeEmail, type Seat, type SeatChange } from "./seats";

const NOW = new Date("2026-12-01T00:00:00Z");
const EMAIL = "hubot@example.com";
const EXPIRES = new Date("2026-12-08T00:00:00Z");
const INVITED: Seat = { state: "invited", email: EMAIL, expiresAt: EXPIRES, version: 1 };
const ACTIVE: Seat = { state: "active", email: EMAIL, userId: "hubot1", version: 2 };
const REMOVED: Seat = { state: "removed", email: EMAIL, version: 3 };

const INVITE: SeatChange = { kind: "invite", email: EMAIL, ownerEmail: "octocat@example.com" };
const JOIN: SeatChange = { kind: "join", userId: "hubot1" };
const REMOVE: SeatChange = { kind: "remove" };
const refuse = (reason: string) => ({ kind: "refuse", reason });

describe("decideSeatChange", () => {
  test.each<[string, Seat | null, SeatChange, unknown]>([
    ["invites a new address", null, INVITE, { kind: "invite", atVersion: 0 }],
    ["invites again on an open invite", INVITED, INVITE, { kind: "invite", atVersion: 1 }],
    ["invites a removed member again", REMOVED, INVITE, { kind: "invite", atVersion: 3 }],
    ["refuses to invite an active member", ACTIVE, INVITE, refuse("already_member")],
    ["refuses to invite the owner, however the setting is written", null, { ...INVITE, ownerEmail: " Hubot@Example.com" } as SeatChange, refuse("is_owner")],
    ["joins an open invite", INVITED, JOIN, { kind: "join", atVersion: 1, email: EMAIL }],
    ["leaves the seat of its own user as it is", ACTIVE, JOIN, { kind: "unchanged" }],
    ["refuses another user on an active seat", ACTIVE, { kind: "join", userId: "other" }, refuse("not_invited")],
    ["refuses a join with no seat", null, JOIN, refuse("not_invited")],
    ["refuses a join on a removed seat", REMOVED, JOIN, refuse("not_invited")],
    ["revokes an open invite", INVITED, REMOVE, { kind: "remove", atVersion: 1, was: "invited" }],
    ["removes a member", ACTIVE, REMOVE, { kind: "remove", atVersion: 2, was: "member" }],
    ["leaves a removed seat as it is", REMOVED, REMOVE, { kind: "unchanged" }],
    ["refuses to remove an address with no seat", null, REMOVE, refuse("not_invited")],
  ])("%s", (_name, seat, change, decision) => {
    expect(decideSeatChange(seat, change, NOW)).toEqual(decision as never);
  });

  test("an invite is open up to its expiry and closed from then on", () => {
    expect(decideSeatChange(INVITED, JOIN, new Date(EXPIRES.getTime() - 1))).toMatchObject({ kind: "join" });
    expect(decideSeatChange(INVITED, JOIN, EXPIRES)).toEqual({ kind: "refuse", reason: "invite_expired" });
  });
});

describe("normalizeEmail", () => {
  test.each([
    [" Mona.Lisa+factory@Example.co.uk ", "mona.lisa+factory@example.co.uk"],
    ["o'brien@example.com", "o'brien@example.com"],
  ])("reads %p", (raw, email) => {
    expect(normalizeEmail(raw)).toBe(email);
  });

  test.each(["", "mona", "mona@", "@example.com", "mona@example", "a b@example.com", "mona@example.com, eve@example.com", "Mona <mona@example.com>", "mona@example.com\nbcc: eve@example.com", ".mona@example.com", "mo..na@example.com", `${"a".repeat(200)}@example.com`])("refuses %p", (raw) => {
    expect(normalizeEmail(raw)).toBeNull();
  });
});
