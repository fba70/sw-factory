"use server";

import { ConnectedSource } from "@factory/core";
import { disconnectGitHubAccount, GITHUB_PROVIDER, unlinkIdentity } from "@factory/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "../../../../auth";
import { LINK_FAILED_PATH, LINKED_PATH } from "../../../../github-link";
import { linkDeps } from "../../../../identity-links/deps";
import { startLink } from "../../../../identity-links/link-flow";
import { requirePrincipal } from "../../../../principal";
import { db } from "../../../../services";

/** Sends the browser to GitHub to prove the account. Better Auth's state names this user and session, so no one else can finish it. */
export async function connectGitHub(): Promise<never> {
  await requirePrincipal();
  const { url } = await auth().api.linkSocialAccount({ body: { provider: GITHUB_PROVIDER, callbackURL: LINKED_PATH, errorCallbackURL: LINK_FAILED_PATH }, headers: await headers() });
  if (!url) throw new Error("Better Auth returned no GitHub authorization URL");
  redirect(url);
}

export async function disconnectGitHub(form: FormData): Promise<void> {
  const me = await requirePrincipal();
  await disconnectGitHubAccount(db().db, me.id, z.string().min(1).max(100).parse(form.get("linkId")));
  revalidatePath("/settings/account");
}

/** Sends the browser to the provider to prove the account. A POST, so neither a prefetch nor a stray link issues a state. */
export async function startLinking(form: FormData): Promise<void> {
  const me = await requirePrincipal();
  const provider = ConnectedSource.parse(form.get("provider"));
  const authorize = await startLink(await linkDeps(provider), { userId: me.id, sessionId: me.sessionId });
  redirect(authorize?.href ?? `/settings/account?link=not_connected&provider=${provider}`);
}

export async function disconnectIdentity(form: FormData): Promise<void> {
  const me = await requirePrincipal();
  const provider = ConnectedSource.parse(form.get("provider"));
  await unlinkIdentity(db().db, me.id, provider, z.uuid().parse(form.get("requestId")));
  revalidatePath("/settings/account");
}
