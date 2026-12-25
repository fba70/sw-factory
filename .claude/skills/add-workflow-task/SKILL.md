---
name: add-workflow-task
description: Add a new pipeline task (Vercel Workflows) to packages/pipeline, wire its deps, give it a timeout and retry policy, start it from the dashboard or the job reactor under an idempotency key, and test it with the fakes in packages/testing. Use when a change needs a new step that runs in the pipeline, or when you register, rename or start a task.
---

# Add a pipeline task

A pipeline task is one function in the registry in `packages/pipeline/src/run-task.ts`. One durable workflow, `apps/web/src/pipeline/workflow.ts`, runs every task in slices: function calls of a few minutes each. You do not write a workflow or a step for a new task. Tasks do every write that moves job state. The dashboard only starts them.

Worked example: `configureWebhook`. Read these four files before you start:

- `packages/pipeline/src/ops/configure-webhook.ts` holds the logic. It takes a deps object and returns a result.
- `packages/pipeline/src/ops/configure-webhook.test.ts` tests it against Postgres and `FakeGitHub`.
- `packages/pipeline/src/services.ts` builds its deps in `withConfigureWebhookDeps`.
- `apps/web/src/app/(dashboard)/setup/github-app/actions.ts` starts it from a server action.

A larger example with a sandbox is `connectLogin` in `packages/pipeline/src/connect/login.ts`. Commit `54bfe41` added it and shows the minimal file set.

## Steps

1. Decide whether code starts the task. A task that the dashboard, the reactor or another task starts goes into `TaskName` in `packages/core/src/dispatch.ts`. A smoke, spike or audit task that a person starts through the ops route stays out of `TaskName`, and steps 2 and 7 do not apply to it.

2. Add the task to both tables in `packages/core/src/dispatch.ts`. `TASK_TIMEOUT_SECONDS` holds the seconds per attempt, over all its slices. A task that does its work in one slice must fit one function call, so keep it at 720 or less. `RETRY` holds `maxRetries`, `waitDurationMs` and `backoffScaling`. Both tables use `satisfies Record<TaskName, ...>`, so typecheck fails until each has the new name. Use `maxRetries: 0` unless every step of the task is safe to repeat. `runCommand`, `configureWebhook` and `connectLogin` run once.

3. Write the logic in its own file under the folder for its area, such as `packages/pipeline/src/ops/` or `packages/pipeline/src/job/`.
   - Export an `XDeps` interface and a function `x(deps, input)`. Pass the database, clock, `fetch`, sandboxes and the task starter in through deps. Do not read `process.env` here.
   - Parse untrusted input with a zod schema exported next to the function, as `RunCommandInput` in `packages/pipeline/src/command/run-command.ts` does.
   - Throw `Refused` from `packages/pipeline/src/failure.ts` for a request that cannot succeed on a retry. `classify` treats it as repeatable.
   - Keep pure decisions in `packages/core` and call them from here.

4. Make the task idempotent. The workflow can run it again after a crash, and a caller can start it twice.
   - Derive every id, sandbox name and event idempotency key from the input, never from a random value or the clock. See `turnIdOf`, `sandboxNameOf` and `commandIdOf` in `packages/db/src/jobs.ts`.
   - Load the current state first and return early when the work is already done.
   - If the work can take longer than a few minutes, split it. Return a `SliceEnd` (`packages/core/src/task-run.ts`): `done(value)`, or `resumeIn(ms)` for another slice. Take the slice's clock (`SliceClock`) in through deps, and stop at a safe point when `leftMs()` is 0. Nothing stays in memory between slices. Run a long command detached in the sandbox with `packages/pipeline/src/detached.ts`, and only look at it from each slice. `runTurn` in `packages/pipeline/src/turn/run-turn.ts` is the example.
   - Write through the functions in `packages/db`. They dedupe by idempotency key. Never write the `jobs`, `attempts` or `turns` tables directly.

5. Add a `withXDeps(at, run)` function to `packages/pipeline/src/services.ts`. Call `platformOf(env, ...)` with every variable it needs besides `DATABASE_URL`, or `required(env, ...)` when it needs no sandbox, task or public URL. Then call `run` inside `withDatabase`, which waits for the schema and closes the database in `finally`. Copy `withConfigureWebhookDeps`. Add any new variable to `.env.example`, which `tests/deployment.test.ts` checks, and to `docs/deployment.md` when a deployment must set it.

6. Register the task in `packages/pipeline/src/run-task.ts`: in `PRODUCTION` when it is a `TaskName`, else in `OPERATOR`. Copy the entry of `configureWebhook`: parse the arguments with the zod schema, then call the function inside `withXDeps`. Wrap the entry in `inOneSlice` unless the function returns a `SliceEnd`. Register it in `packages/pipeline/src/dev/local.ts` too when the local factory and the `verify` skill must run it. A task that must know whether this is its last attempt takes the `TaskAttempt` that the registry gives it, as `runTurn` and `openPr` do.

7. Start the task through a `TaskStarter` with an idempotency key built from the input. A repeated key within 24 hours returns the first run.
   - From a server action, call `(await tasks()).start("x", [input], key)`. `tasks()` lives in `apps/web/src/services.ts`. The action calls `requirePrincipal()` or `requireCan("<action>")` first, and lint enforces that. See `apps/web/src/app/(dashboard)/setup/github-app/actions.ts` (key `configureWebhook:<requestId>`) and `apps/web/src/app/(dashboard)/settings/harnesses/actions.ts` (key from `connectLoginKey` in `packages/core/src/connect-login.ts`).
   - From the reactor or another task, use `deps.tasks.start`. Put a key helper next to `kickKey` and `openPrKey` in `packages/core/src/dispatch.ts`. `kickJob` in `packages/db/src/wakes.ts` shows the pattern for `advanceJob`.

8. Test the logic function, not the registration.
   - Use `describeDb`, `freshDatabase({ setup: migrate })` and `createDatabase` for a real Postgres, as `configure-webhook.test.ts` does.
   - Use `FakeGitHub`, `FakeSandboxApi` and `LocalSandboxApi` from `packages/testing`. Pass `github.fetch` as the deps `fetch`.
   - For a `TaskStarter`, write a small object that records its calls. `packages/db/src/turns.test.ts` has one named `fakeTasks`.
   - Test the retry case. Call the function twice with the same input and assert one write.

9. Add a row for the task to the table in section 5.1 of `docs/architecture.md`.

10. Run `pnpm run typecheck`, `pnpm run lint` and `pnpm test packages/pipeline`.
