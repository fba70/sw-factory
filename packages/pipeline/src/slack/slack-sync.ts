import { type BoardCard, boardCard, type InboxItem, inboxOf, itemKeyParts, planSlack, SLACK_SYNC, type SlackMessageRow, type SlackNotice, type SlackOp } from "@factory/core";
import {
  claimSlackMessage,
  countOwnerDmFailure,
  type Db,
  editSlackMessage,
  failSlackMessage,
  forgetSlackFingerprint,
  listBoard,
  loadBoardRow,
  openSlackMessage,
  questionAnswered,
  reopenSlackMessage,
  resolveSlackMessage,
  type SealingKeys,
  settleSourceSave,
  type SlackDestination,
  slackDestination,
  slackMessageById,
  slackMessageRows,
  sourceConfig,
  sourceSave,
  updateSourceConfig,
} from "@factory/db";
import { NOTICE_EVENT, type NoticeFacts, renderNotice, renderResolved, resolutionOf, type SlackMessage, slackNoticeOf, slackRowId } from "@factory/sources";
import { type SlackApi, SlackApiError, type SlackFetch, slackApi, SlackRateLimited, tokenProblem } from "@factory/sources/slack-api";
import { z } from "zod";

export const SlackSyncInput = z.strictObject({ at: z.iso.datetime({ offset: true }) });
export type SlackSyncInput = z.infer<typeof SlackSyncInput>;

export interface SlackSyncDeps {
  db: Db;
  keys: SealingKeys;
  baseUrl: string;
  clock: () => Date;
  runId: string;
  fetch?: SlackFetch;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}

export interface SlackPlan {
  items: InboxItem[];
  notices: SlackNotice[];
  ops: SlackOp[];
  destination: SlackDestination | null;
}

const NOTHING: SlackPlan = { items: [], notices: [], ops: [], destination: null };

async function startNotifying(db: Db, now: Date): Promise<string> {
  const config = await updateSourceConfig(db, "slack", { notifyFrom: now.toISOString() }, (current) => current.notifyFrom === null);
  return config.notifyFrom ?? now.toISOString();
}

export async function slackPlan(db: Db, now: Date): Promise<SlackPlan> {
  const connection = await sourceConfig(db, "slack");
  if (connection?.state !== "connected") return NOTHING;
  const destination = await slackDestination(db, connection.config);
  if (destination.kind === "blocked") return { ...NOTHING, destination };
  const notifyFrom = connection.config.notifyFrom ?? (await startNotifying(db, now));
  const items = inboxOf((await listBoard(db, undefined, now)).map((row) => boardCard(row, now)), now);
  const notices = items.flatMap((item) => slackNoticeOf(item) ?? []);
  const rows = await slackMessageRows(db, notices.map((notice) => notice.key));
  return { items, notices, ops: planSlack(notices, rows, now, new Date(notifyFrom)), destination };
}

export type SlackStop = "rate_limited" | "token" | "destination";
export type SlackSyncResult = { kind: "not_connected" } | { kind: "blocked"; why: string } | { kind: "synced"; done: number; skipped: number; failed: number; stopped: SlackStop | null };

const RECOVERY_MARGIN_S = 60;
const RECOVERY_PAGES = 5;
const GONE = new Set(["message_not_found", "cant_update_message"]);
const NOT_REACHABLE = new Set(["channel_not_found", "not_in_channel", "is_archived"]);
const JOIN_SKIPPED = new Set(["method_not_supported_for_channel_type", "already_in_channel", "missing_scope"]);

class DestinationProblem extends Error {
  constructor(
    readonly channel: string,
    readonly code: string,
    message = `The app cannot post notifications in ${channel}: Slack answered ${code}. Invite the app to the channel with /invite, or pick another channel, then save the destination again.`,
  ) {
    super(message);
  }
}

const noJoinScope = (channel: string, need: string) =>
  `The app cannot ${need} ${channel}, because it is not in the channel and lacks the channels:join scope. On /setup/slack, reinstall the app from the current manifest to add channels:join, then save the destination again.`;

const dmProblem = (error: unknown) =>
  `Slack would not open the owner's DM (${error instanceof SlackApiError ? error.code : String(error)}). Check that the owner's linked Slack account is active, or send notifications to a channel, then save the destination again.`;

async function openDm(db: Db, api: SlackApi, user: string): Promise<string> {
  const channel = z.object({ channel: z.object({ id: z.string().min(1) }) }).parse(await api.call("conversations.open", { users: user })).channel.id;
  await updateSourceConfig(db, "slack", { notifyFailures: 0 }, (config) => config.notifyFailures > 0);
  return channel;
}

export async function slackSync(deps: SlackSyncDeps, _input: SlackSyncInput): Promise<SlackSyncResult> {
  const saved = await sourceSave(deps.db, deps.keys, "slack");
  const { ops, destination } = await slackPlan(deps.db, deps.clock());
  if (!saved || !destination) return { kind: "not_connected" };
  if (destination.kind === "blocked") return { kind: "blocked", why: destination.why };
  const api = slackApi({ token: saved.outbound.botToken, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
  const result = { kind: "synced" as const, done: 0, skipped: 0, failed: 0, stopped: null as SlackStop | null };
  const work = ops.slice(0, SLACK_SYNC.opsPerRun);
  let postTo: string | null;
  try {
    postTo = destination.kind === "channel" ? destination.channel : work.some((op) => op.op === "post") ? await openDm(deps.db, api, destination.user) : null;
  } catch (error) {
    result.stopped = await stopFor(deps, saved.version, error);
    if (result.stopped) return result;
    result.failed++;
    deps.log("slack did not open the owner's DM", { error: error instanceof Error ? error.message : String(error) });
    const config = await countOwnerDmFailure(deps.db, dmProblem(error), SLACK_SYNC.maxFailures);
    if (config.notifyProblem !== null) result.stopped = "destination";
    return result;
  }
  const sync = slackRun(deps, api, destination.kind === "channel" ? destination.channel : null, postTo);
  for (const op of work) {
    try {
      if (await sync.run(op)) result.done++;
      else result.skipped++;
    } catch (error) {
      result.stopped = await stopFor(deps, saved.version, error);
      if (result.stopped) break;
      result.failed++;
      const message = error instanceof Error ? error.message : String(error);
      deps.log("a slack message did not sync", { op: op.op, error: message });
      await failSlackMessage(deps.db, op.op === "post" ? slackRowId(op.notice.key) : op.row.id, message, deps.clock());
    }
  }
  return result;
}

async function stopFor(deps: SlackSyncDeps, saveVersion: string, error: unknown): Promise<SlackStop | null> {
  if (error instanceof SlackRateLimited) {
    deps.log("slack is rate limiting; the next run continues", { until: new Date(error.until).toISOString() });
    return "rate_limited";
  }
  const dead = error instanceof SlackApiError ? tokenProblem(error.code) : null;
  if (dead) {
    deps.log("slack refused the bot token; the connection is failed until the owner saves a new one", {});
    await settleSourceSave(deps.db, "slack", saveVersion, { state: "failed", detail: dead });
    return "token";
  }
  if (error instanceof DestinationProblem) {
    deps.log("the notification channel refused the app", { channel: error.channel });
    const config = await updateSourceConfig(deps.db, "slack", { notifyProblem: error.message }, (current) => current.notify.kind === "channel" && current.notify.id === error.channel && current.notifyProblem === null);
    return config.notifyProblem === null ? null : "destination";
  }
  return null;
}

const messageParams = (message: SlackMessage) => ({ text: message.text, blocks: JSON.stringify(message.blocks), parse: "none", link_names: "false", unfurl_links: "false", unfurl_media: "false" });

const History = z.object({
  messages: z.array(z.object({ ts: z.string(), metadata: z.object({ event_type: z.string(), event_payload: z.record(z.string(), z.unknown()) }).optional() })),
  has_more: z.boolean().optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
});

type Shown = { kind: "notice"; fingerprint: string } | { kind: "resolved"; resolution: string };

function slackRun(deps: SlackSyncDeps, api: SlackApi, notifyChannel: string | null, postTo: string | null) {
  const facts: NoticeFacts = { baseUrl: deps.baseUrl };
  const joined = new Map<string, Promise<void>>();
  const unjoinable = new Set<string>();

  async function call(channel: string, method: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    try {
      return await api.call(method, { channel, ...params });
    } catch (error) {
      if (error instanceof SlackApiError && channel === notifyChannel && NOT_REACHABLE.has(error.code)) throw new DestinationProblem(channel, error.code);
      throw error;
    }
  }

  /**
   * chat:write.public posts to a public channel the app is not in, but reading its history needs membership, so the app joins first.
   * A private channel refuses the join and must have invited the app. An app installed before the manifest asked for channels:join
   * cannot join, so it still posts and only history recovery is lost.
   */
  const join = (channel: string): Promise<void> => {
    if (channel.startsWith("D")) return Promise.resolve();
    let joining = joined.get(channel);
    if (!joining) {
      joining = call(channel, "conversations.join", {}).then(
        () => undefined,
        (error: unknown) => {
          if (!(error instanceof SlackApiError && JOIN_SKIPPED.has(error.code))) throw error;
          if (error.code === "missing_scope") unjoinable.add(channel);
        },
      );
      joined.set(channel, joining);
    }
    return joining;
  };

  async function findPosted(channel: string, rowId: string, since: Date, ifHistoryUnreadable: "post_again" | "stop_for_reinstall"): Promise<string | null> {
    await join(channel);
    const oldest = String(Math.floor(since.getTime() / 1000) - RECOVERY_MARGIN_S);
    let cursor: string | undefined;
    let pages = 0;
    do {
      const params = { oldest, limit: "200", include_all_metadata: "true", ...(cursor ? { cursor } : {}) };
      const page = History.parse(
        await call(channel, "conversations.history", params).catch((error: unknown) => {
          const notIn = (error instanceof SlackApiError || error instanceof DestinationProblem) && error.code === "not_in_channel";
          if (!(notIn && unjoinable.has(channel))) throw error;
          if (ifHistoryUnreadable === "post_again") return { messages: [] };
          throw new DestinationProblem(channel, "missing_scope", noJoinScope(channel, "read the history of"));
        }),
      );
      const hit = page.messages.find((m) => m.metadata?.event_type === NOTICE_EVENT && m.metadata.event_payload.row === rowId);
      if (hit) return hit.ts;
      cursor = page.has_more ? page.response_metadata?.next_cursor || undefined : undefined;
    } while (cursor && ++pages < RECOVERY_PAGES);
    return null;
  }

  async function postNew(channel: string, rowId: string, notice: SlackNotice, message: SlackMessage): Promise<string> {
    await join(channel);
    const metadata = JSON.stringify({ event_type: NOTICE_EVENT, event_payload: { row: rowId, item: notice.key } });
    return z.object({ ts: z.string() }).parse(await call(channel, "chat.postMessage", { ...messageParams(message), metadata })).ts;
  }

  /** chat.update needs membership, which an app posting through chat:write.public may lack. */
  async function update(channel: string, ts: string, message: SlackMessage): Promise<void> {
    const params = { ts, ...messageParams(message) };
    try {
      await call(channel, "chat.update", params);
    } catch (error) {
      const notIn = (error instanceof SlackApiError || error instanceof DestinationProblem) && error.code === "not_in_channel";
      if (!notIn || channel.startsWith("D")) throw error;
      await join(channel);
      if (unjoinable.has(channel)) throw new DestinationProblem(channel, "missing_scope", noJoinScope(channel, "update its notifications in"));
      await call(channel, "chat.update", params);
    }
  }

  async function showResolved(row: SlackMessageRow, ts: string, card: BoardCard | null, resolution: string): Promise<void> {
    try {
      await update(row.channel, ts, renderResolved(row, card, resolution, facts));
    } catch (error) {
      if (!(error instanceof SlackApiError && GONE.has(error.code))) throw error;
    }
  }

  async function putBackWinner(id: string, shown: Shown): Promise<void> {
    const now = await slackMessageById(deps.db, id);
    if (now?.state === "resolved" && now.ts && now.resolution !== null && !(shown.kind === "resolved" && shown.resolution === now.resolution)) {
      const found = await loadBoardRow(deps.db, now.job);
      await showResolved(now, now.ts, found && boardCard(found, deps.clock()), now.resolution);
    } else if (now?.state === "open" && !(shown.kind === "notice" && shown.fingerprint === now.fingerprint)) {
      await forgetSlackFingerprint(deps.db, id, now.fingerprint, deps.clock());
    }
  }

  async function deliver(channel: string, rowId: string, ts: string, notice: SlackNotice, message: SlackMessage): Promise<string> {
    try {
      await update(channel, ts, message);
      return ts;
    } catch (error) {
      if (!(error instanceof SlackApiError && GONE.has(error.code))) throw error;
      return postNew(channel, rowId, notice, message);
    }
  }

  async function openOrDeleteDuplicate(rowId: string, channel: string, ts: string, fingerprint: string, postedNow: boolean): Promise<boolean> {
    if (await openSlackMessage(deps.db, rowId, deps.runId, ts, fingerprint, deps.clock())) return true;
    const row = await slackMessageById(deps.db, rowId);
    const duplicate = postedNow && row?.state !== "posting" && row?.ts !== ts;
    deps.log("another run claimed the slack message first", { row: rowId, deleted: duplicate });
    if (duplicate) await call(channel, "chat.delete", { ts });
    return false;
  }

  async function post(notice: SlackNotice): Promise<boolean> {
    if (postTo === null) throw new Error("a post was planned without a channel to post to");
    const id = slackRowId(notice.key);
    const claim = await claimSlackMessage(
      deps.db,
      { id, itemKey: notice.key, kind: notice.kind, job: notice.item.card.id, channel: postTo, fingerprint: notice.fingerprint },
      deps.runId,
      deps.clock(),
      SLACK_SYNC.leaseMs,
    );
    if (claim.kind === "held") return false;
    const message = renderNotice(notice.item, facts);
    const found = claim.kind === "reclaimed" ? (claim.ts ?? (await findPosted(claim.channel, id, claim.firstClaimedAt, "post_again"))) : null;
    const ts = found ? await deliver(claim.channel, id, found, notice, message) : await postNew(claim.channel, id, notice, message);
    return openOrDeleteDuplicate(id, claim.channel, ts, notice.fingerprint, ts !== found);
  }

  async function edit(row: SlackMessageRow & { ts: string }, notice: SlackNotice): Promise<boolean> {
    const now = await slackMessageById(deps.db, row.id);
    if (now?.state !== "open" || now.ts !== row.ts || now.fingerprint !== row.fingerprint || now.pendingAt?.getTime() !== row.pendingAt?.getTime()) return false;
    const ts = await deliver(row.channel, row.id, row.ts, notice, renderNotice(notice.item, facts));
    if (await editSlackMessage(deps.db, row.id, { ts: row.ts, fingerprint: row.fingerprint, pendingAt: row.pendingAt }, { ts, fingerprint: notice.fingerprint }, deps.clock())) return true;
    if (ts !== row.ts) await call(row.channel, "chat.delete", { ts });
    else await putBackWinner(row.id, { kind: "notice", fingerprint: notice.fingerprint });
    return false;
  }

  async function reopen(row: SlackMessageRow, notice: SlackNotice): Promise<boolean> {
    if (!(await reopenSlackMessage(deps.db, row.id, deps.runId, deps.clock()))) return false;
    const message = renderNotice(notice.item, facts);
    const ts = row.ts ? await deliver(row.channel, row.id, row.ts, notice, message) : await postNew(row.channel, row.id, notice, message);
    return openOrDeleteDuplicate(row.id, row.channel, ts, notice.fingerprint, ts !== row.ts);
  }

  async function resolve(row: SlackMessageRow): Promise<boolean> {
    const now = deps.clock();
    const found = await loadBoardRow(deps.db, row.job);
    const card = found && boardCard(found, now);
    const question = row.kind === "question" ? itemKeyParts(row.itemKey, row.job)?.instance : undefined;
    const answered = question !== undefined && (await questionAnswered(deps.db, row.job, question));
    const resolution = resolutionOf(row.kind, row.itemKey, { card, questionAnswered: answered });
    const ts = row.ts ?? (await findPosted(row.channel, row.id, row.firstClaimedAt, "stop_for_reinstall"));
    if (ts) await showResolved(row, ts, card, resolution);
    if (await resolveSlackMessage(deps.db, row, resolution, now, ts)) return true;
    await putBackWinner(row.id, { kind: "resolved", resolution });
    return false;
  }

  return {
    run(op: SlackOp): Promise<boolean> {
      switch (op.op) {
        case "post":
          return post(op.notice);
        case "edit":
          return edit(op.row, op.notice);
        case "reopen":
          return reopen(op.row, op.notice);
        case "resolve":
          return resolve(op.row);
      }
    },
  };
}
