/**
 * A slice may take most of a function call, so the Workflow SDK must not run one after other work in the same call:
 * it queues each step, and stops starting steps in a call that is a minute old.
 */
function oneSlicePerCall(env: NodeJS.ProcessEnv): void {
  env.WORKFLOW_MAX_INLINE_STEPS ??= "0";
  env.WORKFLOW_V2_TIMEOUT_MS ??= "60000";
}

/** Next calls this once before the server takes requests, so a deployment that cannot sign anyone in, or cannot send live updates, fails at its start. */
export async function register(): Promise<void> {
  oneSlicePerCall(process.env);
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "production") return;
  const [{ authConfig }, { normalizeEmail, OWNER_EMAIL_SETTING }] = await Promise.all([import("./auth"), import("@factory/core")]);
  const { directAddress } = await import("@factory/db");
  const { ownerEmail } = authConfig(process.env);
  // The sign-in page answers every address the same, so nobody would see there that no owner is set.
  if (normalizeEmail(ownerEmail ?? "") === null) throw new Error(`Sign-in is not configured: set ${OWNER_EMAIL_SETTING} to the owner's email address.`);
  directAddress(process.env);
}
