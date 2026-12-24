import type { Actor, CommentNote, ExternalSource, JobId, RefOf, RepoFullName, SourceRef, ThreadState } from "@factory/core";
import type { SourceEvent, SourceUser, UserOf } from "./events";
import type { IngestRefusal, RefusalDetail } from "./ingest";

export type SourceAct = "file" | "answer" | "stop";

/** The thread as the source shows it now, read before a claim so a stale or out-of-order delivery cannot file a withdrawn issue. */
export interface SourceThread {
  /** Not closed, canceled, archived or deleted. */
  open: boolean;
  /** Carries the factory label. */
  filed: boolean;
  /** May file a new job now: open and filed, and in a state the source files from. */
  fileable: boolean;
  title: string;
  body: string;
  /** The thread's labels, a label in a group as `group:name`. `parseOverrides` reads the factory's own from them. */
  labels: readonly string[];
  /** Where the thread runs when no `repo:` label routes it: a GitHub issue's own repo, or Linear's default. */
  defaultRepo: RepoFullName | null;
}

/** What the factory already knows of a source's threads, so a scan reads only what could have been missed. */
export interface PollTargets<R extends SourceRef = SourceRef> {
  /** Enabled repos, the only ones whose threads can file a job. */
  repos: RepoFullName[];
  /** A thread with a job, at any stage, never files again. */
  known: ReadonlySet<JobId>;
  /** Jobs neither failed, merged nor asked to stop. `askedAt`: when the open question was asked, while the job waits. */
  open: { job: JobId; ref: R; askedAt: Date | null }[];
  /**
   * Failed jobs, which a person may retry by filing the thread again after `endedAt`: when the attempt began to end, its
   * stop request or else its failure. A person who stops by unlabeling and relabels before the stop lands is retrying.
   */
  failed: { job: JobId; ref: R; endedAt: Date }[];
}

export interface ScanOptions {
  /** Which tick this is; a scan cut short by its budget starts further along on the next one. */
  tick: number;
  log: (msg: string, fields: Record<string, unknown>) => void;
}

export type Posted = { commentId: number | string; action: "created" | "edited" };

/** `since`: no earlier write under the note's marker can predate it, so the search for one may start there. */
export interface NoteContext {
  jobUrl: string | null;
  since: Date | null;
}

/** The outbound half of a source. It holds source credentials, so only Workflow tasks build one, through `defineLink`. */
export interface SourceLink<S extends ExternalSource = ExternalSource> {
  readonly source: S;
  /** The factory actor this user acts as, or null when the source shows they may not do `act`. `repo`: where the act runs, when a label routed it away from the thread's own repo. */
  verify(user: SourceUser, ref: SourceRef, act: SourceAct, repo?: RepoFullName): Promise<Actor | null>;
  current(ref: SourceRef): Promise<SourceThread>;
  /** Writes or edits the one comment `marker` names on the thread, so a repeat edits instead of posting twice. `since` bounds the search as in `NoteContext`. */
  post(ref: SourceRef, marker: string, body: string, since?: Date | null): Promise<Posted>;
  /** Writes a job's note in the source's own words, under `marker` as `post` does. */
  note(ref: SourceRef, marker: string, note: CommentNote, context: NoteContext): Promise<Posted>;
  /** Moves the thread to the state the job implies. A repeat writes nothing. */
  mark(ref: SourceRef, state: ThreadState): Promise<void>;
  refusal(reason: IngestRefusal, ref: SourceRef, detail: RefusalDetail): string;
  /**
   * Who filed the thread last and when, so a retry answers one filing once. Null when the source cannot tell, such as a
   * timeline too long to read: the retry then goes ahead, keyed to the attempt alone.
   */
  lastFiled?(ref: SourceRef): Promise<{ at: Date; by: SourceUser; bot: boolean } | null>;
  /** The retrying person's own words since `since` (the failure), as the retry note; null when they wrote none. */
  retryNote?(ref: SourceRef, by: SourceUser, since: Date): Promise<string | null>;
  /** The events the source's current state implies, for threads a missed webhook left behind. A source with no polling backup has none. */
  scan?(targets: PollTargets, options: ScanOptions): AsyncIterable<SourceEvent>;
}

export interface LinkImpl<S extends ExternalSource> {
  verify(user: UserOf<S>, ref: RefOf<S>, act: SourceAct, repo?: RepoFullName): Promise<Actor | null>;
  current(ref: RefOf<S>): Promise<SourceThread>;
  post(ref: RefOf<S>, marker: string, body: string, since?: Date | null): Promise<Posted>;
  note(ref: RefOf<S>, marker: string, note: CommentNote, context: NoteContext): Promise<Posted>;
  mark(ref: RefOf<S>, state: ThreadState): Promise<void>;
  refusal(reason: IngestRefusal, ref: RefOf<S>, detail: RefusalDetail): string;
  lastFiled?(ref: RefOf<S>): Promise<{ at: Date; by: SourceUser; bot: boolean } | null>;
  retryNote?(ref: RefOf<S>, by: UserOf<S>, since: Date): Promise<string | null>;
  scan?(targets: PollTargets<RefOf<S>>, options: ScanOptions): AsyncIterable<SourceEvent>;
}

export function defineLink<S extends ExternalSource>(source: S, impl: LinkImpl<S>): SourceLink<S> {
  const own = (ref: SourceRef): RefOf<S> => {
    if (ref.source !== source) throw new Error(`the ${source} link was handed a ${ref.source} thread`);
    return ref as RefOf<S>;
  };
  const ownUser = (user: SourceUser): UserOf<S> => {
    if (user.source !== source) throw new Error(`the ${source} link was handed a ${user.source} user`);
    return user as UserOf<S>;
  };
  const { lastFiled, retryNote, scan } = impl;
  const ours = <T extends { ref: SourceRef }>(rows: T[]) => rows.filter((row): row is T & { ref: RefOf<S> } => row.ref.source === source);
  return {
    source,
    verify: (user, ref, act, repo) => impl.verify(ownUser(user), own(ref), act, repo),
    current: (ref) => impl.current(own(ref)),
    post: (ref, marker, body, since) => impl.post(own(ref), marker, body, since),
    note: (ref, marker, note, context) => impl.note(own(ref), marker, note, context),
    mark: (ref, state) => impl.mark(own(ref), state),
    refusal: (reason, ref, detail) => impl.refusal(reason, own(ref), detail),
    ...(lastFiled && { lastFiled: (ref: SourceRef) => lastFiled(own(ref)) }),
    ...(retryNote && { retryNote: (ref: SourceRef, by: SourceUser, since: Date) => retryNote(own(ref), ownUser(by), since) }),
    ...(scan && { scan: (targets: PollTargets, options: ScanOptions) => scan({ ...targets, open: ours(targets.open), failed: ours(targets.failed) }, options) }),
  };
}

export * from "./github-link";
export * from "./ingest";
export * from "./poll";
export * from "./poll-targets";
export * from "./linear/client";
export * from "./linear/link";
