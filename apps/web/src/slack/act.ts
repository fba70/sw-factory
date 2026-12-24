import { type BoardCard, boardCard, type InboxItem, inboxItemOf, type JobId, type Principal, type SlackMessageRow, slackSyncKey } from "@factory/core";
import { type IntentRefusal, loadBoardRow, pressSlackMessage, slackMessageById, submitIntent } from "@factory/db";
import { ephemeral, pendingText, pressRequestId, renderNotice, renderResolved, type SlackPress, slackIntent, type SlackReply } from "@factory/sources";
import { dismissMessage, NO_TEXT, retryJobMessage } from "../jobs/refusals";
import { type Acting, log, type SlackDeps } from "./context";

type Act = Extract<Acting, { kind: "act" }>;

export function refusalText(press: SlackPress, refusal: IntentRefusal): string {
  switch (refusal.refusal) {
    case "already_answered":
      return "Someone already answered this question.";
    case "question_closed":
      return "This question is closed.";
    case "not_an_option":
      return "The question did not offer that option.";
    case "held_by":
      return NO_TEXT.held_by;
    case "already_stopped":
      return NO_TEXT.stopping;
    case "role":
      return NO_TEXT.role;
    default:
      if ("merge" in refusal && refusal.merge === "head_moved") return "The pull request changed since this message was sent. The message updates in a moment; review the new head before you approve.";
      if (press.action === "retry_job") return retryJobMessage(refusal);
      if (press.action === "dismiss") return dismissMessage(refusal);
      return NO_TEXT.not_offered;
  }
}

interface Recorded {
  row: SlackMessageRow;
  card: BoardCard;
  item: InboxItem;
  now: Date;
}

export async function actOnNotice(deps: SlackDeps, me: Principal, request: Act, answer: (message: SlackReply) => Promise<void>): Promise<void> {
  const say = deps.log ?? log;
  let recorded: Recorded | null;
  try {
    recorded = await record(deps, me, request, answer);
  } catch (error) {
    say("a slack press failed", { action: request.press.action, error: String(error) });
    return answer(ephemeral("The factory could not record that. Press again in a minute, or use the dashboard."));
  }
  if (!recorded) return;
  try {
    await showPending(deps, me, request, recorded, answer);
  } catch (error) {
    say("a recorded slack press did not redraw its message", { action: request.press.action, error: String(error) });
  }
  await kick(deps, request.triggerId);
}

async function record(deps: SlackDeps, me: Principal, request: Act, answer: (message: SlackReply) => Promise<void>): Promise<Recorded | null> {
  const row = await slackMessageById(deps.db, request.rowId);
  if (!row || row.state === "resolved") return refuse(answer, "This notification is already settled. Open the dashboard for the job's current state.");
  if (row.state === "posting") return refuse(answer, "The notification is still being posted. Press again in a moment.");
  const now = (deps.clock ?? (() => new Date()))();
  const { card, item } = await inboxNow(deps, row.job, now);
  if (!card || !item || item.key !== row.itemKey) {
    await kick(deps, request.triggerId);
    return refuse(answer, "The job moved on since this message was sent. It updates in a moment.");
  }
  const built = slackIntent(request.press, card, row.itemKey, pressRequestId(request.triggerId));
  if (built.kind === "refused") return refuse(answer, built.message);
  const result = await submitIntent(deps.db, deps.tasks, me, row.job, built.intent);
  (deps.log ?? log)("slack press", { action: request.press.action, job: row.job, ok: result.ok });
  if (!result.ok) return refuse(answer, refusalText(request.press, result));
  return { row, card, item, now };
}

async function refuse(answer: (message: SlackReply) => Promise<void>, text: string): Promise<null> {
  await answer(ephemeral(text));
  return null;
}

async function showPending(deps: SlackDeps, me: Principal, request: Act, { row, card, item, now }: Recorded, answer: (message: SlackReply) => Promise<void>): Promise<void> {
  if (!(await pressSlackMessage(deps.db, row.id, now))) return;
  const facts = { baseUrl: deps.baseUrl };
  const pending = renderNotice(item, facts, { kind: "pending", text: pendingText(request.press, me.login) });
  const noticeNow = async () => {
    const fresh = (await inboxNow(deps, row.job, now)).item;
    return fresh?.key === row.itemKey ? renderNotice(fresh, facts) : null;
  };
  const current = async () => {
    const latest = await slackMessageById(deps.db, row.id);
    if (latest?.state === "open") return latest.pendingAt?.getTime() === now.getTime() ? pending : await noticeNow();
    return latest?.state === "resolved" && latest.resolution !== null ? renderResolved(latest, card, latest.resolution, facts) : null;
  };
  const shown = await current();
  if (shown) await answer({ replace_original: true, ...shown });
  const after = shown === pending ? await current() : null;
  if (after && after !== pending) await answer({ replace_original: true, ...after });
}

async function inboxNow(deps: SlackDeps, job: JobId, now: Date): Promise<{ card: BoardCard | null; item: InboxItem | null }> {
  const found = await loadBoardRow(deps.db, job);
  const card = found && boardCard(found, now);
  return { card, item: card && inboxItemOf(card, now) };
}

async function kick(deps: SlackDeps, triggerId: string): Promise<void> {
  try {
    await (await deps.tasks()).start("slackSync", [{ at: new Date().toISOString() }], slackSyncKey({ delivery: triggerId }));
  } catch (error) {
    (deps.log ?? log)("slackSync did not start; reconcile syncs within a minute", { error: String(error) });
  }
}
