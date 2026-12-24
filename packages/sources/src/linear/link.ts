import { type Actor, clipText, jobIdOf, linearActor, MAX_ATTEMPTS, NOTE_MAX, type RefOf, type RepoFullName, type CommentNote, type ThreadState } from "@factory/core";
import { principalOfExternal, type Queryable } from "@factory/db";
import { neutralize } from "@factory/github";
import { type SourceEvent, taskOf, type UserOf } from "../events";
import { INGEST_REFUSALS, type IngestRefusal, type RefusalDetail, refusalMarker } from "../ingest";
import { defineLink, type PollTargets, type Posted, type ScanOptions, type SourceLink, type SourceThread } from "../link";
import { byKey, POLL, type PollBudget, type PollMeter, pollMeter, rotated } from "../poll";
import { CLOSED_STATE_TYPES, factoryLabelOf, failedLabelOf, hasFactoryLabel, LINEAR_FACTORY_LABEL, LINEAR_FAILED_LABEL, linearUser } from "./adapter";
import type { IssueUpdate, Labeling, LinearClient, LinearComment, LinearIssue, LinearLabel } from "./client";
import { LinearError } from "./client";
import { isFactoryCommentId, linearCommentId } from "./comment-id";
import { pickState, type WantedState } from "./states";

export const REPOSITORY_GROUP = "Repository";

export interface LinearLinkConfig {
  defaultRepo: RepoFullName | null;
  organizationId: string;
}

type LinearRef = RefOf<"linear">;

const REFUSALS: Readonly<Record<IngestRefusal, (detail: RefusalDetail) => string>> = {
  repo_unavailable: ({ repo }) => `The factory does not work on ${repo ?? "the repository this issue names"}. Ask the factory's owner to add and enable it, then remove and add the \`factory\` label again.`,
  not_permitted: () => "The person who added the `factory` label may not file jobs with the factory. Guests and apps cannot, and neither can a member whose linked factory account has a role that cannot file.",
  no_repo: () => `The factory could not tell which repository this issue belongs to. Add one label from the \`${REPOSITORY_GROUP}\` group or a \`repo:\` label naming a registered repository, or ask the factory's owner to set a default repository, then remove and add the \`factory\` label again.`,
  bad_label: ({ note }) => `The factory could not read this issue's labels. ${neutralize(note ?? "")} Fix the labels, then remove and add the \`factory\` label again.`,
  job_pruned: () => "The factory already finished a job for this issue, and its history has been deleted. Open a new issue to run it again.",
  too_many_attempts: () => `The factory has made ${MAX_ATTEMPTS} attempts at this issue, the most it makes for one job. Its attempts and why they failed are on the factory's dashboard.`,
};

/** A label in a group reads as `group:name`, so a `Repository` group label and a flat `repo:` label are the same override. */
const labelText = ({ name, group }: LinearLabel) => (group === null ? name : `${sameName(group, REPOSITORY_GROUP) ? "repo" : group}:${name}`);

const LAST_ATTEMPT = `That was the factory's last attempt at this issue, so it cannot be retried.`;

const quoted = (text: string) => neutralize(text).split("\n").map((line) => `> ${line}`).join("\n");

function noteBody(note: CommentNote, jobUrl: string | null): string {
  switch (note.kind) {
    case "claimed":
      return [
        `**Marshal Factory** is working on this issue.${jobUrl ? ` Follow the job at ${jobUrl}.` : ""}`,
        "It comments here when it has a question or if the job fails. Remove the `factory` label or cancel the issue to stop it.",
      ].join("\n\n");
    case "question": {
      const options = note.options.map((option, i) => `${i + 1}. ${neutralize(option)}`);
      const ask = options.length > 0 ? "Answer with a comment on this issue: an option number, or your answer in your own words." : "Answer with a comment on this issue.";
      return ["**Marshal Factory** has a question:", quoted(note.text), ...(options.length > 0 ? [options.join("\n")] : []), ask].join("\n\n");
    }
    case "retried":
      return `**Marshal Factory** is trying this issue again: attempt ${note.attempt}, on a new branch.${jobUrl ? ` Follow the job at ${jobUrl}.` : ""}`;
    case "failed":
      return [
        `**Marshal Factory** could not finish this issue because ${note.text}.`,
        note.last ? LAST_ATTEMPT : `Remove the \`factory\` label and add it again to retry it${jobUrl ? `, or retry it from ${jobUrl}` : ""}.`,
      ].join("\n\n");
    case "stopped":
      return [`**Marshal Factory** stopped working on this issue: the job was stopped${jobUrl ? ` at ${jobUrl}` : ""}.`, note.last ? LAST_ATTEMPT : "Remove the `factory` label and add it again to start a new attempt."].join("\n\n");
    case "pr":
      return `**Marshal Factory** opened a pull request for this issue: ${note.url}. Review and merge it on GitHub.`;
    case "merged":
      return `**Marshal Factory** merged ${note.url} for this issue.`;
  }
}

/** The `factory` label stays on through a failure, so only a label added again retries. */
const MOVES: Readonly<Record<ThreadState, { state: WantedState; evenIfClosed: boolean; restoreFactoryLabel: boolean; failed: "add" | "remove" | null }>> = {
  started: { state: "in_progress", evenIfClosed: false, restoreFactoryLabel: false, failed: null },
  working: { state: "in_progress", evenIfClosed: true, restoreFactoryLabel: true, failed: "remove" },
  review: { state: "in_review", evenIfClosed: false, restoreFactoryLabel: false, failed: "remove" },
  failed: { state: "todo", evenIfClosed: false, restoreFactoryLabel: false, failed: "add" },
  stopped: { state: "todo", evenIfClosed: false, restoreFactoryLabel: false, failed: null },
  stopped_from_thread: { state: "todo", evenIfClosed: false, restoreFactoryLabel: false, failed: null },
  done: { state: "done", evenIfClosed: true, restoreFactoryLabel: false, failed: "remove" },
};

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const CLOSED_THREAD: SourceThread = { open: false, filed: false, fileable: false, title: "", body: "", labels: [], defaultRepo: null };

const isClosed = (issue: LinearIssue) => issue.archived || CLOSED_STATE_TYPES.has(issue.stateType);

const filedOn = (issue: LinearIssue) => hasFactoryLabel(issue.labels) || !issue.labelsComplete;

function stopOf(issue: LinearIssue | null): "closed" | "unfiled" | null {
  if (!issue || isClosed(issue)) return "closed";
  return filedOn(issue) ? null : "unfiled";
}

export function linearLink(client: LinearClient, db: Queryable, config: LinearLinkConfig, budget: PollBudget = POLL): SourceLink<"linear"> {
  async function readIssue(ref: LinearRef): Promise<LinearIssue | null> {
    const issue = await client.issue(ref.issue);
    if (!issue) await client.assertOrganization(config.organizationId);
    return issue;
  }

  async function lastLabeled(ref: LinearRef): Promise<{ at: Date; by: UserOf<"linear"> } | null> {
    const label = factoryLabelOf((await client.issue(ref.issue))?.labels ?? []);
    const labeled = label ? (await client.labeling(ref.issue, label.id, [])).labeled : null;
    return labeled && { at: new Date(labeled.at), by: linearUser(labeled.by) };
  }

  async function post(ref: LinearRef, marker: string, body: string): Promise<Posted> {
    const id = linearCommentId(marker);
    try {
      await client.createComment({ id, issueId: ref.issue, body });
      return { commentId: id, action: "created" };
    } catch (error) {
      if (!(error instanceof LinearError)) throw error;
      const existing = await client.comment(id);
      if (!existing) throw error;
      if (!existing.archived) await client.updateComment(id, body);
      return { commentId: id, action: "edited" };
    }
  }

  async function workspaceLabel(name: string): Promise<string | undefined> {
    return (await client.labelsNamed(name)).find((l) => !l.archived && !l.isGroup)?.id;
  }

  async function mark(ref: LinearRef, thread: ThreadState): Promise<void> {
    const move = MOVES[thread];
    const issue = await readIssue(ref);
    if (!issue || issue.archived) return;
    const labels = issue.labelsComplete ? issue.labels : await client.issueLabels(issue.id);
    const movable = move.evenIfClosed || !CLOSED_STATE_TYPES.has(issue.stateType);
    const target = movable ? pickState(await client.teamStates(issue.teamId), move.state) : null;
    const stateId = target && target.id !== issue.stateId ? target.id : undefined;
    const failed = failedLabelOf(labels);
    const add = [
      move.restoreFactoryLabel && !factoryLabelOf(labels) ? await workspaceLabel(LINEAR_FACTORY_LABEL) : undefined,
      move.failed === "add" && !failed ? await workspaceLabel(LINEAR_FAILED_LABEL) : undefined,
    ].filter((id) => id !== undefined);
    const remove = move.failed === "remove" && failed ? [failed.id] : [];
    const update: IssueUpdate = { ...(stateId && { stateId }), ...(add.length > 0 && { addedLabelIds: add }), ...(remove.length > 0 && { removedLabelIds: remove }) };
    if (Object.keys(update).length > 0) await client.updateIssue(ref.issue, update);
  }

  return defineLink("linear", {
    async verify(user, ref, act): Promise<Actor | null> {
      const person = act === "file" ? ((await lastLabeled(ref))?.by ?? user) : user;
      const principal = await principalOfExternal(db, "linear", person.id, config.organizationId);
      if (principal) return { actor: principal.actor, role: principal.role };
      if (act === "stop") return { actor: linearActor(person.id, person.name), role: "member" };
      const member = await client.user(person.id);
      return member?.active && !member.guest && !member.app ? { actor: linearActor(member.id, member.name), role: "member" } : null;
    },
    async current(ref) {
      const issue = await readIssue(ref);
      if (!issue) return CLOSED_THREAD;
      const open = !isClosed(issue);
      const filed = filedOn(issue);
      const labels = issue.labelsComplete ? issue.labels : await client.issueLabels(issue.id);
      return { open, filed, fileable: open && filed && issue.stateType === "unstarted", title: issue.title, body: issue.body, labels: labels.map(labelText), defaultRepo: config.defaultRepo };
    },
    post: (ref, marker, body) => post(ref, marker, body),
    note: (ref, marker, note, { jobUrl }) => post(ref, marker, noteBody(note, jobUrl)),
    mark,
    refusal: (reason, _ref, detail) => REFUSALS[reason](detail),
    async lastFiled(ref) {
      const labeled = await lastLabeled(ref);
      return labeled && { ...labeled, bot: false };
    },
    async retryNote(ref, by, since) {
      const { comments } = await client.commentsSince(ref.issue, since, null);
      const latest = comments.filter((c) => c.author?.id === by.id && !isFactoryCommentId(c.id)).sort(byCreatedAt).at(-1);
      const note = latest?.body.trim() ?? "";
      return note ? clipText(note, NOTE_MAX) : null;
    },
    scan: (targets, options) => scanIssues(client, targets, options, budget, readIssue),
  });
}

const refusedSince = (labeling: Labeling, labeledAt: number) => labeling.comments.some((c) => Date.parse(c.updatedAt) >= labeledAt);

const byCreatedAt = (a: LinearComment, b: LinearComment) => Date.parse(a.createdAt) - Date.parse(b.createdAt);

async function* scanIssues(
  client: LinearClient,
  targets: PollTargets<LinearRef>,
  options: ScanOptions,
  budget: PollBudget,
  readIssue: (ref: LinearRef) => Promise<LinearIssue | null>,
): AsyncGenerator<SourceEvent> {
  const { tick } = options;
  const meter = pollMeter("linear", budget, ["ready", "questions", "stops", "labelers"], options);
  const refOf = (issue: LinearIssue): LinearRef => ({ source: "linear", issue: issue.id });

  meter.phase(4);
  const fresh: LinearIssue[] = [];
  const filed = [...targets.open, ...targets.failed].map((t) => t.ref.issue);
  let cursor: string | null = null;
  do {
    if (!meter.spend("ready")) break;
    const after: string | null = cursor;
    const page: { issues: LinearIssue[]; next: string | null } | null = await meter.tried({ page: after }, () => client.readyIssues(LINEAR_FACTORY_LABEL, LINEAR_FAILED_LABEL, filed, after));
    if (!page) break;
    fresh.push(...page.issues.filter((i) => hasFactoryLabel(i.labels) && !targets.known.has(jobIdOf(refOf(i)))));
    cursor = page.next;
  } while (cursor);

  const open = [...targets.open].sort(byKey((o) => o.job));
  meter.phase(3);
  for (const { ref, askedAt } of rotated(open.filter((o) => o.askedAt), tick)) {
    if (!askedAt) continue;
    const replies = await allReplies(client, meter, ref, askedAt);
    for (const c of replies?.sort(byCreatedAt) ?? []) {
      if (!c.author || isFactoryCommentId(c.id)) continue;
      yield { kind: "answer", ref, replyId: c.id, body: c.body, at: c.createdAt, by: linearUser(c.author) };
    }
  }

  meter.phase(2);
  const readMissing = async (ref: LinearRef) => (meter.spend("stops") ? meter.tried({ issue: ref.issue }, async () => ({ issue: await readIssue(ref) })) : null);
  const ids = rotated(open, tick).map((o) => o.ref);
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    if (!meter.spend("stops")) continue;
    const found = await meter.tried({ issues: chunk.length }, () => client.issues(chunk.map((r) => r.issue)));
    if (!found) continue;
    for (const ref of chunk) {
      const read = found.has(ref.issue) ? { issue: found.get(ref.issue)! } : await readMissing(ref);
      const why = read && stopOf(read.issue);
      if (why) yield { kind: "stop", ref, why, by: null };
    }
  }

  meter.phase(1);
  let claims = 0;
  for (const issue of rotated(fresh.sort(byKey((i) => i.id)), tick)) {
    const ref = refOf(issue);
    const label = factoryLabelOf(issue.labels);
    if (!label || claims >= budget.maxNewClaims || !meter.spend("labelers")) continue;
    const refusals = INGEST_REFUSALS.map((reason) => linearCommentId(refusalMarker(reason, ref)));
    const labeling = await meter.tried({ issue: issue.id }, () => client.labeling(issue.id, label.id, refusals));
    if (!labeling?.labeled) continue;
    if (refusedSince(labeling, Date.parse(labeling.labeled.at))) continue;
    claims++;
    yield { kind: "file", ref, repo: null, task: taskOf(issue.title, issue.body), by: linearUser(labeling.labeled.by) };
  }
  meter.report();
}

async function allReplies(client: LinearClient, meter: PollMeter<"questions">, ref: LinearRef, askedAt: Date): Promise<LinearComment[] | null> {
  const replies: LinearComment[] = [];
  let cursor: string | null = null;
  do {
    if (!meter.spend("questions")) return null;
    const after: string | null = cursor;
    const page: { comments: LinearComment[]; next: string | null } | null = await meter.tried({ issue: ref.issue }, () => client.commentsSince(ref.issue, askedAt, after));
    if (!page) return null;
    replies.push(...page.comments);
    cursor = page.next;
  } while (cursor);
  return replies;
}
