import type { TaskAttempt } from "@factory/core";
import { type Db, retryStuckSlackMessages, type SealingKeys, settleSourceSave, type SourceConfig, sourceConfig, sourceSave } from "@factory/db";
import { SlackApiError, type SlackFetch, slackApi, SlackRateLimited, tokenProblem } from "@factory/sources/slack-api";
import { z } from "zod";

export const ConnectSlackInput = z.strictObject({ savedAt: z.iso.datetime() });
export type ConnectSlackInput = z.infer<typeof ConnectSlackInput>;

export interface ConnectSlackDeps {
  db: Db;
  keys: SealingKeys;
  fetch?: SlackFetch;
  clock?: () => Date;
}

export type ConnectSlackResult = { kind: "connected"; teamId: string } | { kind: "failed"; reason: string } | { kind: "superseded" };

const rateLimitedReason = (error: SlackRateLimited) =>
  `Slack rate-limited the token check until ${new Date(error.until).toISOString()}. After that, press Save on /setup/slack to check again.`;

const unreachedReason = (error: unknown) =>
  `The factory could not finish the token check with Slack (${error instanceof SlackApiError ? error.code : String(error)}). Press Save and check again on /setup/slack.`;

export async function connectSlack(deps: ConnectSlackDeps, _input: ConnectSlackInput, attempt: TaskAttempt): Promise<ConnectSlackResult> {
  const connected = async (teamId: string): Promise<ConnectSlackResult> => {
    await retryStuckSlackMessages(deps.db);
    return { kind: "connected", teamId };
  };
  const stored = await sourceConfig(deps.db, "slack");
  if (stored?.state === "connected" && stored.config.teamId !== null) return connected(stored.config.teamId);
  const saved = await sourceSave(deps.db, deps.keys, "slack");
  if (!saved) return { kind: "superseded" };
  const fail = async (reason: string): Promise<ConnectSlackResult> =>
    (await settleSourceSave(deps.db, "slack", saved.version, { state: "failed", detail: reason })) ? { kind: "failed", reason } : { kind: "superseded" };
  let who: Awaited<ReturnType<ReturnType<typeof slackApi>["authTest"]>>;
  try {
    who = await slackApi({ token: saved.outbound.botToken, ...(deps.fetch ? { fetch: deps.fetch } : {}) }).authTest();
  } catch (error) {
    const reason = error instanceof SlackRateLimited ? rateLimitedReason(error) : error instanceof SlackApiError ? tokenProblem(error.code) : null;
    if (reason !== null) return fail(reason);
    if (attempt.last) return fail(unreachedReason(error));
    throw error;
  }
  const now = (deps.clock ?? (() => new Date()))();
  const config = (current: SourceConfig["slack"]) => ({ teamId: who.teamId, teamName: who.teamName, botUserId: who.botUserId, notifyFrom: current.notifyFrom ?? now.toISOString() });
  if (!(await settleSourceSave(deps.db, "slack", saved.version, { state: "connected", detail: null, config }))) return { kind: "superseded" };
  return connected(who.teamId);
}
