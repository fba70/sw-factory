import { expect, test } from "@factory/testing/test";
import { webhookRunNote } from "./webhook-copy";

test("a press waits until its own run's recorded result, whatever the stored secret does meanwhile", () => {
  expect(webhookRunNote(true, null, false)).toMatchObject({ waiting: true, failed: false, text: expect.stringContaining("Resetting the webhook") as string });
  expect(webhookRunNote(true, { outcome: "configured" }, false)).toEqual({ waiting: false, failed: false, text: "Webhook reset. GitHub sends every delivery here, signed with the new secret." });
  expect(webhookRunNote(false, { outcome: "configured" }, false)).toMatchObject({ waiting: false, text: expect.stringContaining("signed with the stored secret") as string });
});

test("a run that failed or found no hook says so, with its reason", () => {
  expect(webhookRunNote(true, { outcome: "failed", detail: "GitHub answered 502." }, false), "a failure claims nothing about which secret GitHub holds").toEqual({
    waiting: false,
    failed: true,
    text: "The webhook was not reset: GitHub answered 502. Run it again; GitHub may still sign with the previous secret until it succeeds.",
  });
  expect(webhookRunNote(false, { outcome: "no_hook", detail: "The App has no webhook yet." }, false)).toMatchObject({ waiting: false, failed: true, text: expect.stringContaining("no webhook yet") as string });
});

test("only a press with no result after the wait says none has come; a late result still wins", () => {
  expect(webhookRunNote(true, null, true)).toMatchObject({ waiting: false, failed: true, text: expect.stringContaining("No result from the webhook task yet") as string });
  expect(webhookRunNote(true, { outcome: "configured" }, true)).toMatchObject({ failed: false });
});
