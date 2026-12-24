"use server";

import { confirmKeyBackup } from "@factory/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireCan } from "../../../../principal";
import { db } from "../../../../services";

export type KeyBackupState = { kind: "idle" } | { kind: "confirmed" } | { kind: "error"; message: string };

/** The owner says they saved FACTORY_ENCRYPTION_KEY. The factory never reads or shows the key here: it records the owner's word. */
export async function confirmKeyBackupAction(_previous: KeyBackupState, form: FormData): Promise<KeyBackupState> {
  const me = await requireCan("change_settings");
  const requestId = z.uuid().safeParse(form.get("requestId"));
  if (!requestId.success) return { kind: "error", message: "The form is incomplete. Reload the page." };
  await confirmKeyBackup(db().db, me.id, requestId.data);
  revalidatePath("/", "layout");
  return { kind: "confirmed" };
}
