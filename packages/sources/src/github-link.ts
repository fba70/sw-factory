import { type Actor, clipText, type GithubRef, githubActor, jobIdOf, MAX_ATTEMPTS, NOTE_MAX, type RepoFullName, type CommentNote, type ThreadState } from "@factory/core";
import { principalOfGitHubUser, type Queryable } from "@factory/db";
import { type FiledIssue, type LabelSpec, neutralize, type PrReader, type RepoRole } from "@factory/github";
import type { SourceEvent } from "./events";
import { FACTORY_LABEL, FAILED_LABEL, githubIssues } from "./github-issues";
import { INGEST_REFUSALS, type IngestRefusal, type RefusalDetail, refusalMarker } from "./ingest";
import { defineLink, type PollTargets, type ScanOptions, type SourceLink } from "./link";
import { byKey, POLL, type PollBudget, pollMeter, rotated } from "./poll";

export type IssueClient = Pick<
  PrReader,
  "issue" | "repoRole" | "upsertIssueComment" | "filedIssues" | "labelTimeline" | "issueCommentsSince" | "addLabels" | "removeLabel" | "createLabel" | "setIssueState"
>;

const FAILED: LabelSpec = { name: FAILED_LABEL, color: "d73a4a", description: "The factory's job for this issue failed. Re-add factory to retry it." };

/** `open`: absent when the state leaves open or closed as the person set it. The issue and its pull request already show `started` and `review`. */
const THREAD: Record<ThreadState, { open?: boolean; add: string[]; remove: string[] }> = {
  started: { add: [], remove: [] },
  review: { add: [], remove: [] },
  working: { open: true, add: [FACTORY_LABEL], remove: [FAILED_LABEL] },
  failed: { add: [FAILED_LABEL], remove: [FACTORY_LABEL] },
  stopped: { add: [], remove: [FACTORY_LABEL] },
  stopped_from_thread: { add: [], remove: [] },
  done: { open: false, add: [], remove: [] },
};

/** Past this many timeline pages the last label is unknown, and a retry goes ahead unchecked. */
const FILING_PAGES = 10;

/** The person's note is written just before they relabel, so it sits on the first pages read from the failure on. */
const RETRY_NOTE_PAGES = 3;

/** A filed job pushes code to the repo and may merge, so triage, which can label, is not enough to file or answer. */
const WRITERS: ReadonlySet<RepoRole> = new Set(["write", "maintain", "admin"]);

const markerOf = (marker: string) => `<!-- factory:${marker} -->`;

const REFUSALS: Readonly<Record<IngestRefusal, (ref: GithubRef, detail: RefusalDetail) => string>> = {
  repo_unavailable: (ref, { repo }) => `The factory does not work on ${repo ?? ref.repo}. Ask the factory's owner to add and enable the repository, then add the label again.`,
  not_permitted: (ref, { repo }) => `Only people with write access to ${repo && repo !== ref.repo ? `${ref.repo} and ${repo}` : ref.repo} can file an issue with the factory.`,
  no_repo: (ref) => `The factory could not tell which repository ${ref.repo}#${ref.number} belongs to. A \`repo:\` label names a registered repository by its full name or its name.`,
  bad_label: (_, { note }) => `The factory could not read this issue's labels. ${neutralize(note ?? "")} Fix the labels, then add the \`factory\` label again.`,
  job_pruned: () => "The factory already finished a job for this issue, and its history has been deleted. Open a new issue to run it again.",
  too_many_attempts: () => `The factory has made ${MAX_ATTEMPTS} attempts at this issue, the most it makes for one job. Its attempts and why they failed are on the factory's dashboard.`,
};

const LAST_ATTEMPT = `That was the factory's last attempt at this issue, so it cannot be retried.`;

const quoted = (text: string) => neutralize(text).split("\n").map((line) => `> ${line}`).join("\n");

function noteBody(note: CommentNote, jobUrl: string | null): string {
  switch (note.kind) {
    case "claimed":
      return [
        `**Marshal Factory** is working on this issue.${jobUrl ? ` Follow the job at ${jobUrl}.` : ""}`,
        "It comments here when it has a question or if the job fails. Remove the `factory` label or close the issue to stop it.",
      ].join("\n\n");
    case "question": {
      const options = note.options.map((option, i) => `${i + 1}. ${neutralize(option)}`);
      const ask = options.length > 0 ? "Reply with an option number, or write your answer." : "Reply with your answer.";
      return ["**Marshal Factory** has a question:", quoted(note.text), ...(options.length > 0 ? [options.join("\n")] : []), ask].join("\n\n");
    }
    case "retried":
      return `**Marshal Factory** is trying this issue again: attempt ${note.attempt}, on a new branch.${jobUrl ? ` Follow the job at ${jobUrl}.` : ""}`;
    case "failed":
      return [
        `**Marshal Factory** could not finish this issue because ${note.text}.`,
        note.last ? LAST_ATTEMPT : `Add the \`factory\` label again to retry it${jobUrl ? `, or retry it from ${jobUrl}` : ""}.`,
      ].join("\n\n");
    case "stopped":
      return [`**Marshal Factory** stopped working on this issue: the job was stopped${jobUrl ? ` at ${jobUrl}` : ""}.`, note.last ? LAST_ATTEMPT : "Add the `factory` label again to start a new attempt."].join("\n\n");
    case "pr":
      return `**Marshal Factory** opened a pull request for this issue: ${note.url}.`;
    case "merged":
      return `**Marshal Factory** merged ${note.url} for this issue.`;
  }
}

export function githubLink(client: IssueClient, db: Queryable, budget: PollBudget = POLL): SourceLink<"github"> {
  const post = (ref: GithubRef, marker: string, body: string, since?: Date | null) => client.upsertIssueComment(ref.repo, ref.number, markerOf(marker), `${body}\n\n${markerOf(marker)}`, since);
  return defineLink("github", {
    async verify(user, ref, act, repo) {
      const principal = await principalOfGitHubUser(db, user.id);
      const actor: Actor = principal ? { actor: principal.actor, role: principal.role } : { actor: githubActor(user.id, user.login), role: "member" };
      // GitHub already asked for triage to remove a label, and for triage or authorship to close.
      if (act === "stop") return actor;
      const repos = new Set([ref.repo, repo ?? ref.repo]);
      for (const r of repos) if (!WRITERS.has(await client.repoRole(r, user.login))) return null;
      return actor;
    },
    async current(ref) {
      const issue = await client.issue(ref.repo, ref.number);
      const filed = issue.labels.includes(FACTORY_LABEL);
      return { open: issue.open, filed, fileable: issue.open && filed, title: issue.title, body: issue.body, labels: issue.labels, defaultRepo: ref.repo };
    },
    post,
    note: (ref, marker, note, { jobUrl, since }) => post(ref, marker, noteBody(note, jobUrl), since),
    refusal: (reason, ref, detail) => REFUSALS[reason](ref, detail),
    async mark({ repo, number }, state) {
      const want = THREAD[state];
      if (want.open === undefined && want.add.length === 0 && want.remove.length === 0) return;
      const issue = await client.issue(repo, number);
      if (want.open === true && !issue.open) await client.setIssueState(repo, number, "open");
      const add = want.add.filter((label) => !issue.labels.includes(label));
      if (add.includes(FAILED_LABEL)) await client.createLabel(repo, FAILED);
      if (add.length > 0) await client.addLabels(repo, number, add);
      for (const label of want.remove) if (issue.labels.includes(label)) await client.removeLabel(repo, number, label);
      if (want.open === false && issue.open) await client.setIssueState(repo, number, "closed");
    },
    async retryNote({ repo, number }, by, since) {
      const { items } = await client.issueCommentsSince(repo, number, since, RETRY_NOTE_PAGES);
      const latest = items.filter((c) => c.author.id === by.id && !c.author.bot && Date.parse(c.createdAt) > since.getTime()).at(-1);
      const note = latest?.body.trim() ?? "";
      return note ? clipText(note, NOTE_MAX) : null;
    },
    async lastFiled({ repo, number }) {
      const { labeled } = await client.labelTimeline(repo, number, FACTORY_LABEL, FILING_PAGES);
      return labeled && { at: new Date(labeled.at), by: { source: "github", id: labeled.by.id, login: labeled.by.login }, bot: labeled.by.bot };
    },
    scan: (targets, options) => scanIssues(client, targets, options, budget),
  });
}

/**
 * Stateless: it derives every event from GitHub's current state and the factory's rows, and `ingest` dedupes each one
 * against what a webhook already applied. Events are built with `githubIssues.parse`, so they pass the webhook's filters.
 */
async function* scanIssues(client: IssueClient, targets: PollTargets<GithubRef>, { tick, log }: ScanOptions, budget: PollBudget): AsyncGenerator<SourceEvent> {
  const meter = pollMeter("github", budget, ["repos", "stops", "labelers", "questions"], { tick, log });

  const lists = new Map<RepoFullName, { numbers: ReadonlySet<number>; complete: boolean }>();
  const ended = new Map(targets.failed.map((f) => [f.job, f.endedAt]));
  /** `endedAt`: set for a failed job's thread, which files again only by a label added after its attempt began to end. */
  const labeled: { ref: GithubRef; issue: FiledIssue; endedAt: Date | null }[] = [];
  for (const repo of rotated([...targets.repos].sort(), tick)) {
    if (!meter.spend("repos")) continue;
    const listed = await meter.tried({ repo }, () => client.filedIssues(repo, FACTORY_LABEL));
    if (!listed) continue;
    const issues = listed.issues.filter((i) => !i.isPr);
    lists.set(repo, { numbers: new Set(issues.map((i) => i.number)), complete: listed.complete });
    for (const issue of issues) {
      const ref = { source: "github", repo, number: issue.number } as const;
      const job = jobIdOf(ref);
      const endedAt = targets.known.has(job) ? ended.get(job) : null;
      if (endedAt !== undefined) labeled.push({ ref, issue, endedAt });
    }
  }
  const open = [...targets.open].sort(byKey((o) => o.job));

  // Answers first: a person is waiting on each one.
  meter.phase(3);
  for (const { ref, askedAt } of rotated(open.filter((o) => o.askedAt), tick)) {
    if (!askedAt) continue;
    const maxPages = meter.room();
    if (maxPages === 0) {
      meter.unread("questions");
      continue;
    }
    const read = await meter.tried({ repo: ref.repo, number: ref.number }, () => client.issueCommentsSince(ref.repo, ref.number, askedAt, maxPages));
    meter.charge(read?.pages ?? 1);
    for (const c of read?.items ?? []) {
      const event = githubIssues.parse({ kind: "comment", repo: ref.repo, number: ref.number, isPr: false, commentId: c.id, body: c.body, createdAt: c.createdAt, author: c.author });
      if (event.kind === "answer") yield event;
    }
  }

  meter.phase(2);
  for (const { ref } of rotated(open, tick)) {
    const list = lists.get(ref.repo);
    if (!list || list.numbers.has(ref.number)) continue;
    // Past a full page the issue may still be filed; ingest reads it before it stops anything, so that read is charged here.
    if (!list.complete && !meter.spend("stops")) continue;
    yield { kind: "stop", ref, why: "unfiled", by: null };
  }

  meter.phase(1);
  let claims = 0;
  for (const { ref, issue, endedAt } of rotated(labeled.sort(byKey((f) => jobIdOf(f.ref))), tick)) {
    const maxPages = meter.room();
    if (claims >= budget.maxNewClaims || maxPages === 0) {
      meter.unread("labelers");
      continue;
    }
    const timeline = await meter.tried({ repo: ref.repo, number: ref.number }, () => client.labelTimeline(ref.repo, ref.number, FACTORY_LABEL, maxPages));
    meter.charge(timeline?.pages ?? 1);
    // Null when the timeline outran the budget: a later label may name someone else, so only the webhook files it.
    if (!timeline?.labeled) continue;
    const labeledAt = Date.parse(timeline.labeled.at);
    if (endedAt && labeledAt <= endedAt.getTime()) continue;
    // A refusal answers this labeling already; only a new label asks again.
    const refusals = INGEST_REFUSALS.map((reason) => markerOf(refusalMarker(reason, ref)));
    if (timeline.comments.some((c) => c.author.bot && refusals.some((m) => c.body.includes(m)) && Date.parse(c.updatedAt) >= labeledAt)) continue;
    // The factory adds the label itself when a dashboard retry starts; parse drops a bot's label, so that never reads as a person's retry.
    const event = githubIssues.parse({ kind: "label", added: true, label: FACTORY_LABEL, repo: ref.repo, number: ref.number, title: issue.title, body: issue.body, isPr: false, sender: timeline.labeled.by });
    if (event.kind !== "file") continue;
    claims++;
    yield event;
  }

  meter.report();
}
