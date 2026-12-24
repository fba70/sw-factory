import type { WebhookRunResult } from "@factory/db";

/**
 * The button's name, which every sentence that tells the owner to press it repeats. A plain module, so the server page can
 * call it. The App's manifest already points its webhook here with a secret GitHub generated, so the button is a repair.
 */
export const WEBHOOK_BUTTON = "Reset webhook";

/** How long the card waits for a run's result before it says none has come. */
export const WEBHOOK_WAIT_MS = 90_000;

/**
 * What the card says about one press: its run's own recorded result when there is one, otherwise that it is under way,
 * or, once WEBHOOK_WAIT_MS has passed (`late`), that no result has come.
 */
export function webhookRunNote(rotate: boolean, result: WebhookRunResult | null, late: boolean): { text: string; waiting: boolean; failed: boolean } {
  if (result?.outcome === "configured") {
    return { text: rotate ? "Webhook reset. GitHub sends every delivery here, signed with the new secret." : "Webhook reset. GitHub sends every delivery here, signed with the stored secret.", waiting: false, failed: false };
  }
  if (result?.outcome === "no_hook") return { text: "Nothing changed: the App has no webhook yet. Follow the step below, then press the button again.", waiting: false, failed: true };
  // A run can fail after it sealed the new secret, so the copy promises nothing about which secret GitHub holds.
  if (result?.outcome === "failed") return { text: `The webhook was not reset: ${result.detail.replace(/[.\s]+$/, "")}. Run it again; GitHub may still sign with the previous secret until it succeeds.`, waiting: false, failed: true };
  if (late) return { text: "No result from the webhook task yet. It may have stopped: read the workflow logs, then try again.", waiting: false, failed: true };
  return { text: "Resetting the webhook. This card updates when the task finishes.", waiting: true, failed: false };
}
