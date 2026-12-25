---
name: add-event-type
description: Add a new event type (a fact or an intent) to the event log end to end, from its spec in packages/events through its single writer, idempotency key, projection, activity row and tests. Use when a change needs to record something new in the events table, or when you change an existing event's payload.
---

# Add an event type

Everything that happens to a job, a member, a repo or the settings is an event in the `events` table. A spec in `packages/events` names the event's type, version, stream kind and zod payload. One function in `packages/db` writes it. Projections fold it into tables in the same transaction.

## The system today

The factory turns a team's tickets into pull requests. It is one Vercel project, one Neon Postgres database, and one Vercel Sandbox for each attempt at a job.

| Part | Where | What it does with events |
|---|---|---|
| Dashboard and webhooks | `apps/web` (Next.js) | Records what a person or a source asked for. It never moves a job's stage. |
| Pipeline | `packages/pipeline`, run as Vercel Workflows by `apps/web/src/pipeline` | Records what happened, and moves the job. |
| Timer | Vercel Cron, `/api/cron/tick`, each minute | Starts `reconcile` when something is due, so a lost start is repaired. |
| Sandbox | `packages/driver`, with the agent (Claude or Codex) | Writes numbered lines to a file. The pipeline reads and checks them, because sandbox code is untrusted. |
| Event log | `packages/db` on Neon | Holds every event, and the tables folded from them. |

A job goes through these stages: `queued`, `triage`, `investigating`, `implementing`, `verifying`, `pr`, `waiting`, `merged`, `failed`.

One event goes through the system like this:

1. A writer in `packages/db` opens a transaction and calls `insertEvents`.
2. `insertEvents` checks the payload against the spec, gives the event the next version of its stream, and skips it when the idempotency key exists.
3. The projections update their tables in the same transaction.
4. For an event that belongs to a job, `pg_notify` tells the open dashboard pages to read again.
5. When the job must act, the writer calls `wakeJob` in the same transaction. That marks the job as due.
6. After the commit, `kickJob` starts the `advanceJob` task. If that start fails, the job stays due and `reconcile` starts it later.
7. `advanceJob` loads the job's facts, asks `nextJobStep` for one step, does it, and records the result as a new event.

[docs/architecture.md](../../../docs/architecture.md) has the full design.

## Worked example

`revert.retry_requested` is the owner's Retry revert button. Follow it through these places:

- `packages/events/src/factory.ts` defines `revertRetryRequested` on the `job` stream with `by` and `request_id`.
- `packages/events/src/registry.ts` lists it in `FACTORY_SPECS` and gives it an `ATTEMPT_SCOPE` row.
- `packages/db/src/intents.ts` writes it in `recordRevertRetry` under the key `revert-retry:<mergeId>`.
- `packages/db/src/store.ts` names `recordIntent` as its only writer in `OWNERS`.
- `packages/db/src/projections.ts` folds it into the `merges` table in `mergesProjection`.
- `packages/db/src/job-progress.ts` folds it into the reactor's view of the job.
- `packages/events/src/activity.ts` turns it into an activity row, because a person caused it.
- `apps/web/src/live/timeline.ts` shows it in the job page's timeline.

## Steps

1. Define the spec with `defineEvent(stream, type, 1, z.strictObject({ ... }))`. A fact the factory records goes in `packages/events/src/factory.ts`. A line the in-sandbox driver emits goes in `packages/events/src/agent.ts`. The stream is one of the `StreamKind` values in `packages/events/src/define.ts`. Most types read `noun.past_verb`, such as `merge.approved`. Follow that. Reuse the field schemas already in the file, such as `TurnId`, `AttemptNumber`, `sha` and `name`. Bound every string.

2. Register the spec in `packages/events/src/registry.ts`. Add a factory fact to `FACTORY_SPECS` and a driver line to `LINE_SPECS`. `registry.test.ts` fails when an exported spec is missing.

3. For a `job` stream event, add an `ATTEMPT_SCOPE` row. Typecheck fails until you do.
   - `payload` means the payload carries the attempt number.
   - `by_id` means the attempt comes from an id the payload names, such as `merge_id`.
   - `job` means the fact belongs to the whole job.

4. Write the event from exactly one function in `packages/db`.
   - A person's request is an intent. Add an `Intent` variant and a `recordIntent` branch in `packages/db/src/intents.ts`. Copy `recordRevertRetry`. It locks the job row, checks the offer from `jobActions`, inserts with `insertEvents`, and calls `wakeJob` so the reactor runs.
   - A fact a task records goes through an existing writer such as `recordJobFact` or `recordTurnFact`, or a new one in the file that owns that table.
   - Add the type and its writer to `OWNERS` in `packages/db/src/store.ts`. `append` then refuses the type from anywhere else.

5. Give every write an idempotency key built from its inputs, never from the clock or a random value. A retried task or a double click then converges on one row. For an intent, store the caller's `request_id` in the payload. A repeat with the same `request_id` returns ok, and a different one is refused. `recordRevertRetry` shows both cases.

6. When a person caused the event, put the actor in `by` and add a row to `ACTIVITY` in `packages/events/src/activity.ts`. Add a new action to `ACTIVITY_ACTIONS` if none fits. `packages/db/src/activity.test.ts` fails when a type that `recordIntent` owns has no row. `HUMAN_TYPES` comes from `ACTIVITY`, and the `events_activity` partial index in `packages/db/src/schema.ts` lists those types. So run `pnpm run db:generate`. The generated SQL drops and recreates `events_activity` without `CONCURRENTLY`, which blocks every write to `events` for the whole build. Rewrite it into the concurrent form in [docs/conventions.md](../../../docs/conventions.md#change-the-database-through-a-migration), keep the snapshot as generated, and commit both under `packages/db/drizzle/`. `packages/db/src/migrate.test.ts` fails until you do.

7. When the event changes a projected table, add a `case` to the matching projection in `packages/db/src/projections.ts`. Parse the payload with the spec, as in `revertRetryRequested.payload.parse(event.payload)`. A new `jobs` column also goes into `ATTEMPT_RESET` or `JOB_WIDE` in the same file, and a schema change needs `pnpm run db:generate`. Never write a projected table outside a projection.

8. When the job reactor must act on the event, fold it in `loadJobProgress` in `packages/db/src/job-progress.ts`, and decide the next step in `nextJobStep` in `packages/core/src/job-steps.ts`.

9. Handle the type in the job page timeline. `apps/web/src/live/timeline.ts` switches over every stored type and ends with a `never` check, so typecheck lists what is missing.

10. Test it.
    - `packages/db/src/projections.test.ts` has tests that append events, then compare the live tables with a replay. Add one for your type.
    - `packages/db/src/intents.test.ts` covers intents. Assert the repeat with the same `request_id` writes nothing new.
    - Run `pnpm run typecheck`, `pnpm run lint`, `pnpm test packages/events packages/db`, then the full `pnpm test`.
    - Against a database with real history, `pnpm run db:rebuild --check` exits 1 when a replay differs from the live tables. It needs `DATABASE_URL_UNPOOLED`.

## Changing an existing event

Rows already in the log must keep parsing. Add a field as `.optional()` and give readers a default for the missing case. Never rename, remove or retype a field. `registry.test.ts` has tests that parse old payload shapes. Add one for your change.
