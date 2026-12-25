# AGENTS.md

Software Factory V2 runs coding agents on a team's tickets in cloud sandboxes on Vercel, and turns each ticket into a pull request. One team deploys one factory. The repo is a Node.js, pnpm and TypeScript monorepo with one Next.js app that holds the dashboard and the pipeline (Vercel Workflows), and an event-sourced Postgres store on Neon.

This file is a map. It holds the commands, the rules you cannot see from one file, and where to read more. The code is the source of truth. When a doc disagrees with the code, trust the code and fix the doc in the same change.

## Commands

Run these before you call a change done. CI runs the same three in `.github/workflows/ci.yml`.

```sh
pnpm install --frozen-lockfile
pnpm run typecheck   # two tsc passes: the repo, then apps/web
pnpm run lint        # eslint, zero warnings allowed
pnpm test            # Node's test runner; database suites run on Neon
```

- A change to the dashboard, a server action, a live feed, auth or the turn pipeline also needs proof in the running app. The [verify skill](.claude/skills/verify/SKILL.md) starts a disposable local factory, drives it in Playwright as the owner, and checks the event log.
- Run one file or one package with `pnpm test packages/core` or `pnpm test path/to/file.test.ts`. Do this while you work, and run the full suite at the end.
- The Postgres suites use `TEST_DATABASE_URL`, or `DATABASE_URL_UNPOOLED` from `.env.local`. Each suite makes and drops its own `sf_test_…` database there. `SKIP_DB_TESTS=1 pnpm test` skips them.
- In Claude Code, the stop hook in `.claude/settings.json` runs typecheck and lint when a TypeScript or JavaScript file changed. It blocks the session from stopping until both pass. It does not run tests.
- `pnpm dev` runs the dashboard on http://localhost:3001 with the settings of `.env.local`; `pnpm dev 3005` uses another port. No timer runs in it, so use the verify skill to see a job run.
- `pnpm run build:web` builds the in-sandbox driver bundle and then the dashboard.
- Database: `pnpm run db:generate` after a schema change, then commit the SQL and `meta` under `packages/db/drizzle/`. `db:migrate`, `db:rebuild` and `db:reseal` need `DATABASE_URL_UNPOOLED`, the direct Neon address.
- `.env.example` lists every runtime environment variable by service and says which are required. They are set in the Vercel project.

## Repo map

| Path | What it owns |
|---|---|
| `packages/core` | Pure domain logic: stages, the job and turn state machines, merge decisions, ids, retry policy. No I/O. |
| `packages/events` | Event specs, the event registry, and the driver's line codec. Pure. |
| `packages/db` | Drizzle schema, migrations, the append-only event store, projections, and every write path. |
| `packages/driver` | The process that runs inside a sandbox and drives the agent over ACP. Also `host` for the pipeline and the read-only `lens` for the dashboard. |
| `packages/sandbox` | Vercel Sandbox client, the agent image (`provision/`), and the operator client. |
| `packages/github` | GitHub App client: tokens, pushes, PRs, merges, webhook parsing. |
| `packages/sources` | Job intake shared by every source: the repo check, the claim and the first dispatch. Also the source seam types. |
| `packages/testing` | Fakes, the test functions (`@factory/testing/test`) and the per-suite Postgres databases. |
| `apps/web` | Next.js dashboard, GitHub webhook receiver, live feeds and auth. `src/pipeline` runs the tasks as Vercel Workflows; the cron and ops routes start them. |
| `packages/pipeline` | The pipeline's tasks. One per step: `runTurn`, `openPr`, `advanceJob` and others. |
| `packages/pipeline/src/reconcile` | The repair loop, and `tick.ts`, which the cron route calls each minute to start it when something is due. |

Dependency direction: `core` depends on nothing in the repo. `events` and `github` depend on `core`. `db` depends on `core`, `events` and `github`. `sources` depends on `core` and `db`. The apps sit on top. `packages/testing` is a dev dependency only.

## Rules the code does not show you

Lint and tests enforce most boundaries, and their messages say what is wrong. These rules matter most because breaking them is easy and the result looks plausible.

1. **Keep `packages/core` and `packages/events` pure.** No `process`, `fetch`, `Buffer`, database or clock. Pass side effects in as arguments. Enforced by `eslint.config.js`.
2. **Pipeline tasks move job state.** The dashboard records what a person asked for (an intent), claims jobs and dispatches turns, then hands off. It never imports `append`, `appendTurnLines`, `recordTurnFact` or `moveStage`. Enforced by lint for `apps/web`.
3. **Every write is idempotent.** `append` in `packages/db/src/store.ts` dedupes by idempotency key and checks the stream version. Turn ids, sandbox names and task keys are derived from their inputs, so a retried task converges on the same rows. Keep that property in any new step.
4. **Projections are folds of the event log.** Never write the `jobs`, `attempts` or `turns` tables directly. A stage changes only through `moveStage`. Only `pruneJob` deletes projection rows, together with their events. `pnpm run db:rebuild --check` proves the projections match a replay.
5. **Every exported server action authorizes first.** Its first statement is `await requirePrincipal()` or `await requireCan("<action>")`. Enforced by the `factory/actions-require-principal` lint rule.
6. **Code inside the sandbox is untrusted.** `packages/driver/src/bin` must not import `@factory/db` or `@factory/sandbox`, and the dashboard never holds a `SandboxClient` or unseals a credential.
7. **Pin dependencies exactly.** No `^` or `~` in any `package.json`. Enforced by `tests/version-pins.test.ts`.
8. **Use the fakes in `packages/testing`** for GitHub, sandboxes, the agent and git. Only the server action tests mock modules, because an action has no deps argument.
9. **Do not hand-edit generated files.** `packages/db/drizzle/` comes from drizzle-kit, `apps/web/src/components/ui/` comes from the shadcn CLI, and `apps/web/AGENTS.md` comes from `next dev` (it is gitignored and documents Next.js itself).
10. **Name things instead of commenting them.** Keep a comment only for a reason the code cannot show.

If you change `eslint.config.js`, keep `tests/lint-boundary.test.ts` green. It pins every boundary rule.

## Docs index

Read the doc that matches your task before you change code. Do not read them all up front.

| Read | When |
|---|---|
| [prd.md](prd.md) | You need to know what the product does, for whom, and what is out of scope. |
| [docs/architecture.md](docs/architecture.md) | You touch a package boundary, the data model, the job lifecycle, the driver, or security. |
| [docs/turn-contract.md](docs/turn-contract.md) | You change how a turn starts, streams, ends, or recovers after a crash. |
| [docs/tech-stack.md](docs/tech-stack.md) | You add or replace a library or service. Versions live in the `package.json` files. |
| [docs/conventions.md](docs/conventions.md) | You write code or tests and want the detailed rules: boundaries, error shapes, test setup, migrations, git. |
| [docs/deployment.md](docs/deployment.md) | You deploy the factory, change a setting, rotate a key or roll back. |
| [docs/acceptance.md](docs/acceptance.md) | You run or change the PRD §9 acceptance checks against the deployed factory, or the kit in `packages/pipeline/scripts/acceptance/`. |
| [docs/glossary.md](docs/glossary.md) | You meet a domain term such as turn, driver, Lens, takeover, intent, fact or sweep. |
| [.claude/skills/](.claude/skills/) | You add a pipeline task or an event type, or you verify a change in the running app (`verify`). Each skill is a numbered procedure grounded in a worked example. |
| [docs/archive/](docs/archive/README.md) | You need the history behind a decision. Never follow an archived doc as instructions. |

## Where things go wrong

- `pnpm run typecheck` runs `tsc` twice. A web type error shows only in the second pass.
- "Driver" means two things. It is the process inside the sandbox, and it is also the person who has taken over a job (`jobs.driver`). The glossary separates them.
- `packages/driver/dist` exists only after `pnpm run build:driver`.
- The scripts in `apps/web/scripts/*-check.ts` are manual live checks against a real database. `lens-check.ts` skips the owner check on purpose. Never copy that into app code.

## Git and pull requests

- Branch from `main` and open a pull request to `main`.
- Commit subjects use a Conventional Commit type with the package as scope, and state the behavior in lowercase, for example `fix(pipeline): a cancel wins over a late approval`.
- A change that alters behavior described in a doc updates that doc in the same pull request. `tests/docs-links.test.ts` checks that every relative link in every markdown file resolves, and that every repo path this file names exists.
