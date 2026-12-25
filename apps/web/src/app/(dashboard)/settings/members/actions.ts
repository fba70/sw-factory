"use server";

import { errorText, type JobId, normalizeEmail } from "@factory/core";
import { type InviteResult, inviteMember, kickJobs, removeMember } from "@factory/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authConfig } from "../../../../auth";
import { inviteMail, mailer } from "../../../../email";
import { requireCan } from "../../../../principal";
import { db, tasks } from "../../../../services";

/** `stale`: the seat changed in another tab since this page loaded, so the action was refused and the page should reload. */
export type InviteState = { kind: "idle" } | { kind: "invited"; email: string; mailed: boolean; signInUrl: string } | { kind: "stale"; message: string } | { kind: "error"; message: string };

export type RemoveState = { kind: "idle" } | { kind: "removed" } | { kind: "stale"; message: string } | { kind: "error"; message: string };

const MEMBERS_PATH = "/settings/members";

/** `version` is the seat version the row showed. The invite field sends none, because it names an address the page may not list. */
const SeatForm = z.strictObject({ email: z.string().max(300), requestId: z.uuid(), version: z.string().regex(/^\d+$/).transform(Number).optional() });
const seatForm = (form: FormData) => SeatForm.safeParse({ email: String(form.get("email") ?? ""), requestId: form.get("requestId"), version: form.get("version") ?? undefined });

const staleSeat = (email: string) => `Nothing changed: ${email}'s invite changed in another tab. Reload to see it.`;

const REFUSED: Record<Extract<InviteResult, { kind: "refused" }>["reason"], (email: string) => string> = {
  bad_email: () => "That is not an email address.",
  is_owner: (email) => `${email} is already the owner.`,
  already_member: (email) => `${email} is already a member.`,
};

/** The seat already stands, so a failed mail is told to the owner instead of undoing the invite. */
async function mailInvite(email: string, signInUrl: string, invitedBy: string): Promise<{ mailed: boolean; signInUrl: string }> {
  try {
    await mailer(process.env)(inviteMail(email, signInUrl, invitedBy));
    return { mailed: true, signInUrl };
  } catch (error) {
    console.error(JSON.stringify({ level: "error", component: "web", msg: "an invite could not be mailed", error: errorText(error) }));
    return { mailed: false, signInUrl };
  }
}

export async function invite(_previous: InviteState, form: FormData): Promise<InviteState> {
  const owner = await requireCan("manage_members");
  const input = seatForm(form);
  if (!input.success) return { kind: "error", message: "The invite form is incomplete." };
  const { ownerEmail, baseURL } = authConfig(process.env);
  const result = await inviteMember(db().db, { email: input.data.email, by: owner.actor, requestId: input.data.requestId, ownerEmail, now: new Date(), basedOn: input.data.version });
  // A stale page keeps what it shows, so the refusal stays beside the row it is about until the owner reloads.
  if (result.kind === "stale") return { kind: "stale", message: staleSeat(input.data.email) };
  revalidatePath(MEMBERS_PATH);
  switch (result.kind) {
    case "invited":
      return { kind: "invited", email: result.email, ...(await mailInvite(result.email, new URL("/sign-in", baseURL).href, owner.email)) };
    case "repeated":
      return { kind: "error", message: "This invite was already sent. Press Invite again on its row to send another mail." };
    case "refused":
      return { kind: "error", message: REFUSED[result.reason](normalizeEmail(input.data.email) ?? input.data.email) };
  }
}

// The removal already handed the jobs back and left their wake rows due, so a failed kick only delays the reactor.
async function kickBestEffort(jobs: JobId[], requestId: string): Promise<void> {
  try {
    await kickJobs(await tasks(), jobs, { cause: "intent", id: requestId });
  } catch (error) {
    console.error(JSON.stringify({ level: "warn", component: "web", msg: "could not kick the jobs a removal handed back", error: String(error) }));
  }
}

export async function remove(_previous: RemoveState, form: FormData): Promise<RemoveState> {
  const owner = await requireCan("manage_members");
  const input = seatForm(form);
  if (!input.success) return { kind: "error", message: "The remove form is incomplete." };
  const { requestId } = input.data;
  const result = await removeMember(db().db, { email: input.data.email, by: owner.actor, requestId, now: new Date(), basedOn: input.data.version });
  if (result.kind === "stale") return { kind: "stale", message: staleSeat(input.data.email) };
  revalidatePath(MEMBERS_PATH);
  if (result.kind === "refused") return { kind: "error", message: "That address has no seat." };
  await kickBestEffort(result.handedBack, requestId);
  return { kind: "removed" };
}
