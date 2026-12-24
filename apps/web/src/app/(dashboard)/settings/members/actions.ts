"use server";

import { type JobId, normalizeLogin } from "@factory/core";
import { type InviteResult, invitePath, inviteMember, kickJobs, removeMember } from "@factory/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authConfig } from "../../../../auth";
import { requireCan } from "../../../../principal";
import { db, tasks } from "../../../../services";

/** `stale`: the seat changed in another tab since this page loaded, so the action was refused and the page should reload. */
export type InviteState = { kind: "idle" } | { kind: "invited"; login: string; path: string; expiresAt: string } | { kind: "stale"; message: string } | { kind: "error"; message: string };

export type RemoveState = { kind: "idle" } | { kind: "removed" } | { kind: "stale"; message: string } | { kind: "error"; message: string };

const MEMBERS_PATH = "/settings/members";

/** `version` is the seat version the row showed. The invite field sends none, because it names a login the page may not list. */
const SeatForm = z.strictObject({ login: z.string().max(100), requestId: z.uuid(), version: z.string().regex(/^\d+$/).transform(Number).optional() });
const seatForm = (form: FormData) => SeatForm.safeParse({ login: String(form.get("login") ?? ""), requestId: form.get("requestId"), version: form.get("version") ?? undefined });

const staleSeat = (login: string) => `Nothing changed: ${login}'s invite changed in another tab. Reload to see it.`;

const REFUSED: Record<Extract<InviteResult, { kind: "refused" }>["reason"], (login: string) => string> = {
  bad_login: () => "That is not a GitHub login. Use letters, digits and single hyphens, up to 39 characters.",
  is_owner: (login) => `${login} is already the owner.`,
  already_member: (login) => `${login} is already a member.`,
};

export async function invite(_previous: InviteState, form: FormData): Promise<InviteState> {
  const owner = await requireCan("manage_members");
  const input = seatForm(form);
  if (!input.success) return { kind: "error", message: "The invite form is incomplete." };
  const { ownerLogin } = authConfig(process.env);
  const result = await inviteMember(db().db, { login: input.data.login, by: owner.actor, requestId: input.data.requestId, ownerLogin, now: new Date(), basedOn: input.data.version });
  // A stale page keeps what it shows, so the refusal stays beside the row it is about until the owner reloads.
  if (result.kind === "stale") return { kind: "stale", message: staleSeat(input.data.login) };
  revalidatePath(MEMBERS_PATH);
  switch (result.kind) {
    case "invited":
      return { kind: "invited", login: result.login, path: invitePath(result.token), expiresAt: result.expiresAt.toISOString() };
    case "repeated":
      return { kind: "error", message: "This invite was already sent. Press New link on its row for a link you can copy." };
    case "refused":
      return { kind: "error", message: REFUSED[result.reason](normalizeLogin(input.data.login) ?? input.data.login) };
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
  const result = await removeMember(db().db, { login: input.data.login, by: owner.actor, requestId, now: new Date(), basedOn: input.data.version });
  if (result.kind === "stale") return { kind: "stale", message: staleSeat(input.data.login) };
  revalidatePath(MEMBERS_PATH);
  if (result.kind === "refused") return { kind: "error", message: "That login has no seat." };
  await kickBestEffort(result.handedBack, requestId);
  return { kind: "removed" };
}
