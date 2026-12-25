import { done, isLastAttempt, type SliceEnd, type TaskAttempt, type TaskName, TurnId } from "@factory/core";
import { revivePr, reviveTurn } from "@factory/db";
import { z } from "zod";
import { RunChecksInput, runChecks } from "./checks/run-checks";
import { commandKillAt, noCommandCrash, parseCommandKill } from "./command/crash";
import { RunCommandInput, runCommand } from "./command/run-command";
import { ConnectLoginInput, connectLogin } from "./connect/login";
import { AdvanceInput, advanceJob } from "./job/advance-job";
import { jobCrashAt, noJobCrash } from "./job/crash";
import { auditTurn } from "./ops/audit";
import { ConfigureWebhookInput, configureWebhook } from "./ops/configure-webhook";
import { ConnectSlackInput, connectSlack } from "./ops/connect-slack";
import { controlRequest, controlTurn } from "./ops/control";
import { FollowUpInput, smokeFollowUp } from "./ops/follow-up";
import { ObservePrInput, observePrOps } from "./ops/observe-pr";
import { AnswerInput, ControlOpsInput, JobStateInput, jobState, smokeAnswer, smokeControl } from "./ops/question";
import { RetentionInput, retention } from "./ops/retention";
import { SmokeInput, smokeTurn } from "./ops/smoke";
import { SmokeCommandInput, smokeCommand } from "./ops/smoke-command";
import { SmokeInboxInput, smokeInbox } from "./ops/smoke-inbox";
import { SmokeRetryInput, smokeRetry } from "./ops/smoke-retry";
import { SmokeTakeoverInput, smokeTakeover } from "./ops/smoke-takeover";
import { SpikeCloseInput, spikeClose } from "./ops/spike-close";
import { SpikeRevertInput, spikeRevert } from "./ops/spike-revert";
import { OpenPrInput, openPr } from "./pr/open-pr";
import { ReconcileInput, reconcile } from "./reconcile/reconcile";
import { SyncRepoInput, syncRepo } from "./repo/sync-repo";
import {
  type TaskContext,
  withChecksDeps,
  withCommandDeps,
  withConfigureWebhookDeps,
  withConnectLinearDeps,
  withConnectSlackDeps,
  withGitHubApp,
  withIngestDeps,
  withJobDeps,
  withLoginDeps,
  withPrDeps,
  withReconcileDeps,
  withRetentionDeps,
  withSlackSyncDeps,
  withSyncRepoDeps,
  withTurnDeps,
  withWarmBuildDeps,
} from "./services";
import { SlackSyncInput, slackSync } from "./slack/slack-sync";
import { ConnectLinearInput, connectLinear } from "./sources/connect-linear";
import { IngestSourceInput, ingestSource } from "./sources/ingest-source";
import { PollSourcesInput, pollSources } from "./sources/poll-sources";
import { noCrash, parseSelfKill, selfKillAt } from "./turn/crash";
import type { TurnDeps } from "./turn/deps";
import { runTurn } from "./turn/run-turn";
import { BuildWarmSnapshotInput, buildWarmSnapshot } from "./warm/build-warm-snapshot";

/** One slice of a task's run. `attempt` counts from 1 and rises after a failed or timed-out attempt. */
export interface TaskSlice extends TaskContext {
  task: string;
  args: unknown[];
  run: { runId: string; attempt: number };
}

export type SliceTask = (at: TaskSlice, input: unknown, ops: unknown) => Promise<SliceEnd<unknown>>;

/** A task that ends in the slice that starts it. */
export const inOneSlice =
  (run: (at: TaskSlice, input: unknown, ops: unknown) => Promise<unknown>): SliceTask =>
  async (at, input, ops) =>
    done(await run(at, input, ops));

export const attemptOf = (task: TaskName, { runId, attempt }: TaskSlice["run"]): TaskAttempt => ({ runId, last: isLastAttempt(task, attempt) });

export const RunOps = z.strictObject({ crashAt: z.string(), workspace: z.literal("scratch") }).partial().optional();
const CommandOps = z.strictObject({ crashAt: z.string() }).partial().optional();

/** An operator's crash point ends one attempt, so the result counts the attempts that prove it did. */
export const withAttempts = (end: SliceEnd<object>, { attempt }: TaskSlice["run"]): SliceEnd<object> => (end.kind === "done" ? done({ ...end.value, attempts: attempt }) : end);

const onTurnDeps = (run: (deps: TurnDeps, input: unknown, at: TaskSlice, ops: unknown) => Promise<unknown>): SliceTask =>
  inOneSlice((at, input, ops) => withTurnDeps(at, { crash: noCrash }, (deps) => run(deps, input, at, ops)));

const PRODUCTION = {
  runTurn: async (at, turnId, ops) => {
    const { crashAt, workspace } = RunOps.parse(ops) ?? {};
    const options = { crash: crashAt ? selfKillAt(parseSelfKill(crashAt)) : noCrash, ...(workspace ? { workspace } : {}) };
    return withAttempts(await withTurnDeps(at, options, (deps) => runTurn(deps, TurnId.parse(turnId), attemptOf("runTurn", at.run))), at.run);
  },
  openPr: inOneSlice((at, input) => withPrDeps(at, (deps) => openPr(deps, OpenPrInput.parse(input), attemptOf("openPr", at.run)))),
  advanceJob: (at, input) => {
    const parsed = AdvanceInput.parse(input);
    return withJobDeps(at, at.run.runId, parsed.ops?.crashAt ? jobCrashAt(parsed.ops.crashAt) : noJobCrash, (deps) => advanceJob(deps, parsed));
  },
  runCommand: inOneSlice((at, input, ops) => {
    const { crashAt } = CommandOps.parse(ops) ?? {};
    return withCommandDeps(at, crashAt ? commandKillAt(parseCommandKill(crashAt)) : noCommandCrash, (deps) => runCommand(deps, RunCommandInput.parse(input)));
  }),
  runChecks: (at, input) => withChecksDeps(at, () => {}, (deps) => runChecks(deps, RunChecksInput.parse(input), attemptOf("runChecks", at.run))),
  reconcile: inOneSlice((at, input) => withReconcileDeps(at, (deps) => reconcile(deps, ReconcileInput.parse(input)))),
  slackSync: inOneSlice((at, input) => withSlackSyncDeps(at, at.run.runId, (deps) => slackSync(deps, SlackSyncInput.parse(input)))),
  ingestSource: inOneSlice((at, input) => withIngestDeps(at, (deps) => ingestSource(deps, IngestSourceInput.parse(input)))),
  pollSources: inOneSlice((at, input) => withIngestDeps(at, (deps) => pollSources(deps, PollSourcesInput.parse(input)))),
  retention: inOneSlice((at, input) => withRetentionDeps(at, (deps) => retention(deps, RetentionInput.parse(input)))),
  configureWebhook: inOneSlice((at, input) => withConfigureWebhookDeps(at, (deps) => configureWebhook(deps, ConfigureWebhookInput.parse(input ?? {})))),
  connectLinear: inOneSlice((at, input) => withConnectLinearDeps(at, (deps) => connectLinear(deps, ConnectLinearInput.parse(input), attemptOf("connectLinear", at.run)))),
  connectSlack: inOneSlice((at, input) => withConnectSlackDeps(at, (deps) => connectSlack(deps, ConnectSlackInput.parse(input), attemptOf("connectSlack", at.run)))),
  connectLogin: (at, input) => withLoginDeps(at, (deps) => connectLogin(deps, ConnectLoginInput.parse(input))),
  syncRepo: inOneSlice((at, input) => withSyncRepoDeps(at, (deps) => syncRepo(deps, SyncRepoInput.parse(input)))),
  buildWarmSnapshot: (at, input) => withWarmBuildDeps(at, at.run.runId, (deps) => buildWarmSnapshot(deps, BuildWarmSnapshotInput.parse(input))),
} satisfies Record<TaskName, SliceTask>;

/** What an operator runs by hand through the ops route. Each fits one function call and is never retried. */
const OPERATOR = {
  ping: inOneSlice(async () => ({ ok: true, runtime: `node ${process.version}` })),
  reviveTurn: onTurnDeps((deps, turnId) => reviveTurn(deps.db, deps.tasks, TurnId.parse(turnId))),
  revivePr: onTurnDeps((deps, turnId) => revivePr(deps.db, deps.tasks, TurnId.parse(turnId))),
  smokeTurn: onTurnDeps((deps, input) => smokeTurn(deps.db, deps.tasks, SmokeInput.parse(input), deps.maxRunning)),
  smokeFollowUp: onTurnDeps((deps, input) => smokeFollowUp(deps.db, deps.tasks, FollowUpInput.parse(input), deps.maxRunning)),
  auditTurn: onTurnDeps((deps, turnId, _at, ops) => auditTurn(deps, TurnId.parse(turnId), z.strictObject({ terminate: z.boolean() }).partial().parse(ops ?? {}))),
  controlTurn: onTurnDeps((deps, input, at) => controlTurn(deps, controlRequest(at.run.runId, input))),
  jobState: onTurnDeps((deps, input) => jobState(deps.db, JobStateInput.parse(input), deps.maxRunning)),
  smokeAnswer: onTurnDeps((deps, input) => smokeAnswer(deps.db, deps.tasks, AnswerInput.parse(input))),
  smokeControl: onTurnDeps((deps, input) => smokeControl(deps.db, deps.tasks, ControlOpsInput.parse(input))),
  smokeRetry: onTurnDeps((deps, input) => smokeRetry(deps.db, deps.tasks, SmokeRetryInput.parse(input))),
  smokeInbox: onTurnDeps((deps, input) => smokeInbox(deps.db, SmokeInboxInput.parse(input))),
  smokeTakeover: onTurnDeps((deps, input) => smokeTakeover(deps.db, deps.tasks, SmokeTakeoverInput.parse(input))),
  smokeCommand: onTurnDeps((deps, input) => smokeCommand(deps.db, deps.tasks, SmokeCommandInput.parse(input))),
  observePr: inOneSlice((at, input) => withGitHubApp(at, (app) => observePrOps(app, ObservePrInput.parse(input)))),
  spikeRevert: inOneSlice((at, input) => withGitHubApp(at, (app) => spikeRevert(app, SpikeRevertInput.parse(input)))),
  spikeClose: inOneSlice((at, input) => withGitHubApp(at, (app) => spikeClose(app, SpikeCloseInput.parse(input)))),
} satisfies Record<string, SliceTask>;

const TASKS: Readonly<Record<string, SliceTask>> = { ...PRODUCTION, ...OPERATOR };

export const RUNNABLE_TASKS: readonly string[] = Object.keys(TASKS);

/** Runs one slice of a task from `tasks`; `where` names them in the error an unknown task gets. */
export function sliceFrom(tasks: Readonly<Record<string, SliceTask>>, where: string, at: TaskSlice): Promise<SliceEnd<unknown>> {
  const run = Object.hasOwn(tasks, at.task) ? tasks[at.task] : undefined;
  if (!run) return Promise.reject(new Error(`${where} has no task ${JSON.stringify(at.task)}; it runs ${Object.keys(tasks).join(", ")}`));
  return run(at, at.args[0], at.args[1]);
}

/** Runs one slice of a task: at most one function call. The caller runs the next one while the answer is `continue`. */
export const runTaskSlice = (at: TaskSlice): Promise<SliceEnd<unknown>> => sliceFrom(TASKS, "the factory", at);
