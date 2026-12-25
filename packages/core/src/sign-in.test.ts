import { describe, expect, test } from "@factory/testing/test";
import type { Seat } from "./seats";
import { codeRefusal, decideSignIn, describeRefusal, type OwnerBinding, type SignInInput } from "./sign-in";

const OWNER_EMAIL = "octocat@example.com";
const MEMBER_EMAIL = "hubot@example.com";
const BOUND: OwnerBinding = { userId: "owner1", email: OWNER_EMAIL };
const NOW = new Date("2026-12-01T00:00:00Z");
const EXPIRES = new Date("2026-12-08T00:00:00Z");
const INVITED: Seat = { state: "invited", email: MEMBER_EMAIL, expiresAt: EXPIRES, version: 1 };
const ACTIVE: Seat = { state: "active", email: MEMBER_EMAIL, userId: "hubot1", version: 2 };
const REMOVED: Seat = { state: "removed", email: MEMBER_EMAIL, version: 3 };

const owner = (over: Partial<SignInInput> = {}): SignInInput => ({ email: OWNER_EMAIL, userId: "owner1", ownerEmail: OWNER_EMAIL, binding: BOUND, seat: null, now: NOW, ...over });
const member = (seat: Seat | null, over: Partial<SignInInput> = {}): SignInInput => owner({ email: MEMBER_EMAIL, userId: "hubot1", seat, ...over });
const refused = (reason: string) => ({ kind: "refuse", refusal: { reason } });
const bindTo = (userId: string, email = OWNER_EMAIL) => ({ kind: "bind", role: "owner", binding: { userId, email } });

describe("decideSignIn", () => {
  test.each<[string, SignInInput, unknown]>([
    ["admits the bound owner", owner(), { kind: "allow", role: "owner" }],
    ["reads the setting and the address without regard to case or spaces", owner({ email: "Octocat@Example.com", ownerEmail: " OCTOCAT@example.com " }), { kind: "allow", role: "owner" }],
    ["binds the owner on the first sign-in", owner({ binding: null }), bindTo("owner1")],
    ["moves the binding to the owner's new user", owner({ userId: "owner2" }), bindTo("owner2")],
    ["moves the binding when the setting names someone else", member(null, { ownerEmail: MEMBER_EMAIL }), bindTo("hubot1", MEMBER_EMAIL)],
    ["enters the owner as owner even with a seat", owner({ seat: { ...REMOVED, email: OWNER_EMAIL } }), { kind: "allow", role: "owner" }],
    ["does not admit the bound user once the setting names another owner", owner({ ownerEmail: "next@example.com" }), refused("not_invited")],
    ["joins an invited address", member(INVITED), { kind: "join", role: "member", email: MEMBER_EMAIL, userId: "hubot1", atVersion: 1 }],
    ["admits an active seat's user", member(ACTIVE), { kind: "allow", role: "member" }],
    ["refuses another user on an active seat", member(ACTIVE, { userId: "other" }), refused("not_invited")],
    ["refuses an address with no seat", member(null), refused("not_invited")],
    ["refuses a removed member", member(REMOVED), refused("not_invited")],
    ["refuses an expired invite, from the very moment it expires", member(INVITED, { now: EXPIRES }), refused("invite_expired")],
    ["refuses everyone while no owner is set", member(ACTIVE, { ownerEmail: undefined }), { kind: "refuse", refusal: { reason: "owner_not_configured", setting: "FACTORY_OWNER_EMAIL" } }],
    ["refuses everyone while the owner setting is no address", owner({ ownerEmail: "octocat" }), { kind: "refuse", refusal: { reason: "owner_not_configured", setting: "FACTORY_OWNER_EMAIL" } }],
  ])("%s", (_name, input, decision) => {
    expect(decideSignIn(input)).toEqual(decision as never);
  });
});

describe("codeRefusal", () => {
  test.each<[string, SignInInput, string | null]>([
    ["the owner", owner(), null],
    ["an active member", member(ACTIVE), null],
    ["an open invite", member(INVITED), null],
    ["an expired invite", member(INVITED, { now: EXPIRES }), "invite_expired"],
    ["a removed member", member(REMOVED), "not_invited"],
    ["a stranger", member(null), "not_invited"],
    ["anyone while no owner is set", owner({ ownerEmail: "" }), "owner_not_configured"],
  ])("%s", (_name, input, reason) => {
    expect(codeRefusal(input)?.reason ?? null).toBe(reason);
  });

  test("sends a code exactly to those a sign-in would then admit", () => {
    for (const input of [owner(), owner({ binding: null }), member(ACTIVE), member(INVITED), member(INVITED, { now: EXPIRES }), member(REMOVED), member(null), member(ACTIVE, { ownerEmail: undefined })]) {
      expect(codeRefusal(input) === null).toBe(decideSignIn(input).kind !== "refuse");
    }
  });
});

test("each refusal says what to do next", () => {
  expect(describeRefusal({ reason: "not_invited" })).toContain("Ask the owner");
  expect(describeRefusal({ reason: "invite_expired" })).toContain("seven days");
  expect(describeRefusal({ reason: "owner_not_configured", setting: "FACTORY_OWNER_EMAIL" })).toContain("FACTORY_OWNER_EMAIL");
});
