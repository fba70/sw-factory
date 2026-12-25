# Analysis: move the factory from Render to Vercel and Neon

Date: 2026-12-22. Status on 2026-12-25: the code changes of steps 1 to 6 are done. Nothing has run on a real Vercel project yet; section 9 has the state of each step. The rest of this document describes the code as it was before the change.

The findings come from reading the code in this repo and the public platform docs. Platform limits and prices change, so check them again before you start. Statements marked **(check)** are not confirmed.

## 1. Summary

**The move is possible.** You can replace Render fully with one Next.js app on Vercel and one Neon database.

- Two interfaces hide most of Render: `SandboxApi` in [packages/sandbox/src/api.ts](../../packages/sandbox/src/api.ts) and `TaskStarter` in [packages/core/src/dispatch.ts](../../packages/core/src/dispatch.ts).
- Only 8 files import the Render SDK (section 3).
- The event log, the job logic, the GitHub code and most of the dashboard do not depend on Render.
- The largest part of the work is the pipeline. Render tasks can run for hours. Vercel steps cannot.
- The target is cloud only. A fully local factory is not a requirement (section 5.3).
- Node.js can replace Bun. Production code needs few changes. The tests are the larger part (section 5.10).
- Sign-in uses Better Auth with a code sent by email, and nothing else. GitHub is a connection in the user's account, not a way to sign in (section 5.11). Section 6 lists the environment variables.
- You need the Vercel Pro plan.
- You do not need Cloudflare.

**Recommendation:** first do a small proof on Vercel (step 0 in section 9). It tests the largest unknowns before you change much code.

## 2. What Render does today

| Render product | Use in the factory | Main code |
|---|---|---|
| Web Service | Dashboard, webhooks, live streams, sign-in, model proxy | `apps/web` |
| Workflows | All pipeline tasks | `apps/workflows/src/index.ts` |
| Sandboxes | One isolated machine per job attempt, plus short ones for checks, builds and logins | [packages/sandbox/src/client.ts](../../packages/sandbox/src/client.ts) |
| Sandbox snapshots | A base image, and a warm image per repo | `packages/sandbox/src/snapshot-build.ts` |
| Cron Job | Each minute, starts `reconcile` if something is due | `apps/reconcile/src/tick.ts` |
| Postgres | Event log, projections, live update signal | `packages/db` |

[docs/tech-stack.md](../tech-stack.md) says that V1 of this product used Neon, Vercel and Modal. So this move goes partly back to a design that the author used before.

## 3. How strongly the code depends on Render

### Files that import the Render SDK

| File | Purpose |
|---|---|
| `packages/sandbox/src/api.ts` | Types only |
| `packages/sandbox/src/client.ts` | Types only |
| `packages/sandbox/src/render.ts` | Creates the sandbox API |
| `packages/sandbox/src/workflows.ts` | Starts, reads and cancels tasks |
| `apps/workflows/src/index.ts` | Registers the tasks |
| `apps/workflows/src/dev/local.ts` | Registers the tasks for local checks |
| `apps/workflows/scripts/acceptance/ops.ts` | Acceptance tool |
| `packages/driver/scripts/live-harnesses.ts` | Manual live check |

### Render assumptions outside the SDK

These are easy to miss, because they do not import the SDK:

- **ID formats.** `packages/core/src/ids.ts` accepts only `sbx-…`, `sbg-…` and `snp-…`. Vercel uses other formats.
- **Sandbox groups.** The code stores a group ID with each snapshot and shows the group limit on the health page. I found no equivalent in Vercel Sandbox. An adapter can return one fixed group.
- **Environment.** `RENDER_API_KEY` is required in many places in `apps/workflows/src/services.ts`, and in `apps/web/src/services.ts`.
- **Service lookup.** The workflow service asks the Render API for the dashboard URL if `FACTORY_PUBLIC_URL` is not set.
- **Prices.** `packages/core/src/usage.ts` holds Render sandbox prices and a 15-minute idle tail for the cost display.
- **Text and logo.** Health messages, the setup pages and the footer name Render.

### What already helps

- **Idempotent writes.** Each write has a key. A repeated step gives the same result.
- **State is in Postgres.** `runTurn` reads its progress from the database in each loop. It can stop and continue at any step.
- **The driver runs alone.** The agent process lives inside the sandbox and writes a log file. The pipeline only follows that log, in 10-minute parts, and can connect again after a crash.
- **Repo setup has the same design.** It runs under a lock and writes its exit code to a file, so another run can continue the wait.
- **Few Bun-only calls in production code.** Section 5.10 lists them.

## 4. Target setup

```
 GitHub, Slack, Linear          Browser
          │ webhooks               │
          ▼                        ▼
 ┌───────────── one Next.js app on Vercel (Node.js) ─────────────┐
 │  Dashboard and sign-in   Webhooks   Timer route   Pipeline     │
 │                                                  (Workflows)   │
 └───────┬──────────────────────────────────────────────┬────────┘
         ▼                                              ▼
   Neon Postgres                          Vercel Sandbox, one per job attempt
   event log and state                    Claude or Codex ──► AI Gateway or own key
```

| Part | Product |
|---|---|
| Dashboard, webhooks, sign-in | Next.js on Vercel |
| Pipeline | Vercel Workflows, in the same app |
| Sandboxes | Vercel Sandbox |
| Database | Neon |
| Timer | Vercel Cron |
| Models | AI Gateway, or the saved login of each agent |
| Sign-in email | Nylas |

### One app, with a clear border inside

Today the dashboard and the pipeline are two services. The dashboard cannot start a sandbox or read a stored credential. In one app, both parts run with the same environment variables. A serious bug in the dashboard could then reach the agent keys. For one team with invited users only, this risk is acceptable. The single app is simpler to deploy and needs no address or secret between two services.

Keep the border in the code:

- Move the pipeline from `apps/workflows` to its own package, for example `packages/pipeline`. **(Check that the Workflow SDK finds workflows in a workspace package. If not, put them in a separate folder of `apps/web`.)**
- Only one file in `apps/web` may start pipeline tasks. It implements `TaskStarter`.
- Keep the lint rules in `eslint.config.js` that stop dashboard code from reading credentials or controlling sandboxes. Add an exception only for the pipeline entry files.
- `apps/reconcile` goes away. A timer route replaces it.

### Development on your computer

You can still run the app on your computer with `next dev`. This is for development, not a second factory:

- **Database:** a separate Neon branch. Never the production database, because two timers would then run the same jobs. This also applies to Vercel preview deployments.
- **Pipeline:** the Local World of the Workflow SDK. It needs no setup.
- **Sandboxes:** real Vercel sandboxes, through a development token.
- **Tests:** temporary databases on Neon, one per suite. No Docker.

## 5. Changes for each part

Size: S = small, M = medium, L = large. The sizes compare the parts to each other.

### 5.1 Pipeline: Render Workflows to Vercel Workflows (L)

Vercel has no limit on the length of a full run. But one step can run only as long as one Vercel Function: 300 seconds on Hobby, 800 seconds on Pro, and 1,800 seconds in a Pro beta.

| Task | Limit today | Problem on Vercel | Solution |
|---|---|---|---|
| `runTurn` | 4 hours | Too long | One step per loop. One step per log segment |
| `runChecks` | 2 hours, 20 minutes per command | Too long | Start each command detached, then wait in short steps |
| `buildBaseSnapshot` | 1 hour | Too long | Use a prebuilt image (section 5.2) |
| `buildWarmSnapshot` | 1 hour | Too long | Reuse the setup wait, in short steps |
| `connectLogin` | 35 minutes | Too long | Start the login detached, then poll |
| `openPr` | 30 minutes | Can be too long | Split push, screenshots and PR creation |
| `advanceJob` | 15 minutes | Slightly too long | Lower the limit, or split |
| All others | 1 to 5 minutes | None | Wrap as one step |

The current log segment is 10 minutes. This fits in 800 seconds, but the reserve is small. I recommend 5 minutes.

Other points:

- **Start keys.** Render returns the first run if a key repeats within 24 hours. The Workflow SDK can do the same with `experimental_hook` and `experimental_minRetention`. The names say that the feature is experimental. A small table in Postgres is a safer alternative.
- **Retries.** Render retries a full task. Vercel retries a step. The attempt counter in `packages/db/src/task-attempts.ts` and the "last attempt" logic must change to match.
- **Cancel and status.** Both exist in the Workflow SDK, so `TaskStarter` can stay the same.
- **Build leases.** Snapshot builds send a heartbeat from one long process. With short steps, each step must renew the lease.

### 5.2 Sandboxes: Render to Vercel Sandbox (M)

| Need | Render today | Vercel Sandbox |
|---|---|---|
| Run a command and stream output | Yes | Yes, also detached |
| Read and write files | Yes | Yes |
| Network allow-list | Yes | Yes, and it can change while the sandbox runs |
| Maximum session | 30 days, with sleep | 45 minutes on Hobby, 24 hours on Pro |
| Sleep when idle | Automatic | I found only a manual stop or a timeout in the docs |
| Processes after sleep | Continue | End. Only files stay |
| Snapshot | Sandbox continues | Sandbox stops |
| Root access | Default | With `sudo` |

Results for the code:

- **Stop the sandbox after each turn.** Otherwise you pay for memory until the timeout. The next turn starts it again with the same files.
- **Keep it awake during a turn.** Set the timeout above the 3-hour turn limit.
- **Background processes end between turns.** For example, a development server started by the repo setup does not survive. This is a real change in behavior.
- **Snapshot builds still work.** The code already deletes the builder directly after the snapshot.
- **Snapshots expire after 30 days without use by default.** Set the expiration to `0`, because the code expects that they stay.
- **Viewing files can wake a stopped sandbox.** The Diff and Files tabs run commands in the sandbox. Add a short timeout, and let `reconcile` stop idle sandboxes.

**One prepared image.** Today `packages/sandbox/provision/base.sh` installs the tools into a Render Debian image. Turn this script into a Dockerfile. Vercel Sandbox can start from a custom image in the Vercel Container Registry. This also removes the base snapshot build from the pipeline.

### 5.3 Fully local mode (dropped)

A factory that runs fully on your computer or your own server is not a requirement. This removes a large part of the work: the Docker sandbox adapter, the network proxy container and the Postgres World.

If you need it later, it is still possible. It then uses its own Postgres in Docker, Docker sandboxes and the Postgres World, and it shares nothing with the cloud factory. To keep this option open, keep the `SandboxApi` and `TaskStarter` interfaces.

The repo also has a small local mode for checks. It plays back a recorded agent session, and the `verify` skill uses it. Keep it, but it must start tasks through the Workflow SDK instead of the Render tool.

### 5.4 Database: Render Postgres to Neon (S)

The code uses the standard `pg` driver and Drizzle, so the schema and queries stay.

- **Live updates need a direct connection.** `apps/web/src/live/hub.ts` uses `LISTEN`. The Neon pooled address does not support it.
- **Migrations need a direct connection.** They use a session lock, which the pooled address does not support.
- **Other queries can use the pooled address.** Their locks are limited to one transaction. But `packages/db/src/pool.ts` sends the start option `jit=off`, and the Neon pooler refuses it (tested 2026-12-24). So `db:migrate` stores `jit` and the time limits on the database.
- **The database will not sleep.** The one-minute timer reads it each minute.
- **More connections.** Each Vercel instance opens its own pool. Use small pools.
- **One factory per database.** Production uses the main Neon branch. Development and previews use other branches.

### 5.5 Dashboard: Render Web to Vercel (S to M)

- The app is a standard Next.js 16 app.
- **Live streams.** They stay open for up to 30 minutes today. Vercel ends a function at 800 seconds on Pro. Set the stream lifetime below that. The browser then connects again. The streams also read the database every 5 seconds, so a lost signal causes only a short delay.
- **Shared memory.** The live board and the model proxy keep counters in one process. On Vercel there can be many instances, so these limits apply per instance only.
- **Request size.** Vercel accepts 4.5 MB by default. A 20 MB beta exists. This affects the model proxy and very large webhooks.
- **Driver files.** The dashboard reads `lens.mjs` from disk. The Vercel build must include it.

### 5.6 Models: AI Gateway (S to M)

The factory supports four agents today: Claude, Codex, Cursor and Grok. **The new version starts with Claude and Codex only.** Hide Cursor and Grok in the dashboard and remove them from the image. Keep the general agent interface, so they can come back later. The model proxy at `/api/llm` is used only for Claude, and only when no Claude connection is saved. With a saved connection, the agent calls the provider directly.

| Agent | Recommended path |
|---|---|
| Claude, API use | AI Gateway |
| Claude, subscription | Direct, as today. The gateway also documents Claude Code Max |
| Codex, API use | AI Gateway |
| Codex, ChatGPT login | Direct, as today |

- **Why change the proxy:** it accepts requests up to 15 MB, which is more than the Vercel default.
- **Better key safety:** the Vercel Sandbox firewall can add a key to requests outside the sandbox. The agent then never sees the key. Today a saved key goes into the sandbox.
- **What you lose:** the proxy checks the turn and records the cost of each call. You must rebuild this from gateway data or from the agent's own usage reports.

### 5.7 Timer: Render Cron to Vercel Cron (S)

Move `tick` into a protected route in the app. Hobby permits only one run per day, so this also needs Pro. The Vercel docs now call Cron Jobs "legacy" and point to Schedules **(check which one to use)**. In development, call the route by hand or from a small script.

### 5.8 File storage: Neon buckets (optional)

Nothing in the code needs a bucket today. Events are in Postgres, and screenshots are read from GitHub. Possible later uses are full agent logs, screenshots and archived timelines.

The sources disagree on whether Neon Object Storage is still in beta. It supports only a part of the S3 API.

### 5.9 Cloudflare

| Product | Need |
|---|---|
| Tunnel | Optional. Only to test real webhooks on your computer |
| Workers, Queues, Durable Objects | Not needed. They would add a second platform with no clear benefit |
| R2 | Only if Neon buckets do not fit |

### 5.10 Runtime: Bun to Node.js (M)

This change is optional. Vercel also supports Bun. It is feasible, and it does not depend on the move away from Render.

| Area | Bun today | Node.js replacement | Size |
|---|---|---|---|
| Production code | `Bun.version` in `apps/workflows/src/index.ts`, `Bun.deepEquals` in `apps/workflows/src/ops/audit.ts` | `process.version`, `isDeepStrictEqual` from `node:util` | S |
| Driver build | `Bun.build` in `packages/driver/scripts/build.ts` | esbuild, with a text loader for the imported `SKILL.md` | S |
| Scripts | `bun file.ts` for database commands and tools | `tsx file.ts` | S |
| Acceptance tool | `Bun.file`, `Bun.write`, `Bun.sleep`, `Bun.argv` | `node:fs`, `node:timers/promises`, `process.argv` | S |
| Packages | `bun.lock` and Bun workspaces | pnpm, which also supports `workspace:*` | S |
| Test helpers | `Bun.serve`, `Bun.spawn` and `Bun.which` in `packages/testing` | `node:http`, `node:child_process` | S to M |
| Tests | 310 files import `bun:test`. 17 files use `mock.module` | The test runner built into Node.js. Its module mocks are experimental | M |

- **The driver is already built for Node.js.** The code that runs in the sandbox does not need Bun.
- **Most test edits are mechanical.** The 17 files with module mocks need manual work, because Node.js loads mocks in a different way.
- **Node.js cannot run the TypeScript files directly.** The imports have no file extensions. Next.js handles this for the app, and `tsx` handles it for scripts.
- **Keep Bun in the sandbox image** if the repos that the agents work on use it.
- **Also update** the CI workflow, `AGENTS.md`, the `verify` skill and the docs. They contain Bun commands.

**When to do it:** before the Render work, as a separate change. Then the tests prove that Node.js changed nothing, and later errors have only one possible cause.

### 5.11 Sign-in by email code, and GitHub as a connection (M)

**Requirement:** authentication uses the Better Auth library. Sign-up and sign-in work only with a code that the factory sends to the user's email. There is no password, GitHub sign-in or passkey. A signed-in user can connect a GitHub account on the account page.

The code already uses Better Auth, but with GitHub sign-in and passkeys. Its `emailOTP` plugin supports the new flow.

**Flow:** the user types an email, gets a code, and types the code. If the email is new and allowed, Better Auth creates the account. Sign-up and sign-in are one screen.

**Who can sign up:** Only the owner and invited people, as today. The factory runs agents with your keys and your repos, so open sign-up is not safe.

- `FACTORY_OWNER_EMAIL` names the owner.
- The owner invites a member by email address.
- Other emails see the same message, but no code is sent. This does not show who has an account.

**Recommended settings:**

| Setting | Value | Reason |
|---|---|---|
| `storeOTP` | `"hashed"` | The default is `"plain"` |
| `expiresIn` | 300 seconds | Short life |
| `allowedAttempts` | 3 | The default. Then the user needs a new code |
| Rate limit storage | Database | Memory is separate for each Vercel instance |
| Rate limit on sending | Per email and per IP address | Stops email floods |

**This is more than a new sign-in screen.** Today the GitHub account is the identity of each person:

| Place | Today | Change |
|---|---|---|
| `packages/core/src/sign-in.ts` | Decides access by GitHub ID and login | Decide by verified email |
| `packages/core/src/seats.ts` and the `members` table | A seat is a GitHub login | A seat is an email |
| `owner_binding` table | Stores the owner's GitHub ID | Store the user ID and email |
| `users.github_login` | Required | Remove, or make optional. Show the name or email |
| `member.joined` event | Holds the GitHub ID and login | New event version with the email |
| `packages/db/src/actors.ts`, `access.ts`, `intents.ts`, `identity-links.ts` | Find people through their GitHub account | Use the user ID. Only the lookup of a GitHub issue author still uses the connected GitHub account |
| GitHub App setup | The App must belong to the signed-in owner's GitHub login | Compare with the owner's connected GitHub account |
| Passkey pages and table | Exist | Remove |

#### GitHub connection

There are two separate connections. Both are managed in the dashboard after sign-in.

| Connection | Who | Where | What it does |
|---|---|---|---|
| GitHub account | Each user | Account page | Proves which GitHub user this person is |
| GitHub repos | Owner only (confirmed) | GitHub App setup and Repositories pages | Lets the factory read issues, push code, open and merge pull requests |

**GitHub account.** Use the GitHub provider of Better Auth, only to link an account to a signed-in user (`linkSocial`). The existing `accounts` table can store the link.

- For the owner it is required once, before the GitHub App setup.
- For members it is optional. With it, an issue or comment on GitHub is matched to the right member. Without it, that person appears as an external GitHub user.
- The connection asks only for the GitHub identity, not for access to repos. The current code already deletes the GitHub tokens after use. Keep this.

**GitHub repos.** Keep the GitHub App. It gives short-lived access to selected repos and sends webhooks. A user's GitHub token is a weaker choice: it can reach more repos, and the work stops when that person leaves.

**Settings that keep GitHub out of sign-in:**

| Setting | Value | Reason |
|---|---|---|
| `disabledPaths` | Include `/sign-in/social` | Nobody can start a GitHub sign-in |
| `disableImplicitSignUp` on the GitHub provider | `true` | GitHub cannot create a user |
| `accountLinking.disableImplicitLinking` | `true`, as today | An equal email does not link accounts automatically |
| `accountLinking.allowDifferentEmails` | `true` | The GitHub email can differ from the sign-in email |
| `accountLinking.allowUnlinkingAll` | `true` | GitHub is the only linked account, so the user must be able to remove it |

The code allows only a fixed list of auth addresses (`HTTP_AUTH_ROUTES` in `apps/web/src/auth.ts`). Keep this list: remove the passkey entries and keep the GitHub callback, which the connection needs. Add a test that a GitHub callback without a signed-in user creates no session.

**Use a separate GitHub OAuth app for the account connection**, as today. The GitHub App is private, so GitHub would refuse members who try to connect through it. [docs/architecture.md](../architecture.md) explains this. A GitHub OAuth app has one callback address, so use one app for production and one for development.

#### Email service and data

**Email service:** Nylas sends the codes. Better Auth calls our `sendVerificationOTP` function, and that function calls the Nylas API. There are two ways:

| Way | Good | Bad |
|---|---|---|
| Transactional Send, from a verified domain | No mailbox that can disconnect | Beta. Nylas can still change it |
| Send from a connected mailbox (a "grant") | Not marked as beta | If the connection becomes invalid, a person must sign in to the mailbox again. Until then nobody gets a code |

I recommend Transactional Send. Put the call in one small file, so that a change is easy. For tests, Nylas gives a free `<app-name>.nylas.email` domain.

In development, print the code in the server log if no Nylas key is set. Production must refuse to start without the key.

**Emergency way in:** if email fails, nobody can sign in. Add a small command that creates one code for the owner. It needs the production database address, so only you can run it.

**Start with an empty database.** Then there are no old GitHub accounts or events to convert.

## 6. Environment variables

This is the proposed list for the new version. "New" means that the name does not exist in the code today. The final names can change during the work.

### Required

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Neon address, pooled |
| `DATABASE_URL_UNPOOLED` (new) | Neon address, direct. For live updates and migrations |
| `FACTORY_ENCRYPTION_KEY` | Protects stored credentials. At least 32 characters. Keep a safe copy: without it, the stored credentials are lost |
| `BETTER_AUTH_SECRET` | Protects sessions |
| `BETTER_AUTH_URL` | Public address of the app. Also used for webhooks and links |
| `FACTORY_OWNER_EMAIL` (new) | Email of the owner |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth app. Used only to connect a GitHub account, not to sign in |
| `NYLAS_API_KEY` (new) | Sends the sign-in codes. Optional in development |
| `EMAIL_FROM` (new) | Sender address. Its domain must be verified in Nylas. Optional in development |
| `NYLAS_GRANT_ID` (new) | Sends from a mailbox connected in Nylas instead, so no verified domain is needed |
| `CRON_SECRET` (new) | Lets only Vercel start the one-minute timer |
| `FACTORY_SANDBOX_IMAGE` (new) | Name and version of the agent image |

### Optional

| Variable | Purpose |
|---|---|
| `AI_GATEWAY_API_KEY` (new) | Models through AI Gateway. Not needed if every agent has its own saved login or key |
| `NYLAS_API_URI` (new) | Nylas region address. Default: `https://api.us.nylas.com` |
| `FACTORY_ENCRYPTION_KEY_PREVIOUS` | Old key, only while you change the key |

### Supplied by Vercel

In production, Vercel supplies the access to sandboxes and workflows. You set nothing. For development, `vercel env pull` writes a `VERCEL_OIDC_TOKEN` that expires after some time. Then run the command again. Give the Vercel "Development" and "Preview" environments their own database address, not the production one.

### Existing settings that stay

| Variable | Default | Purpose |
|---|---|---|
| `FACTORY_MAX_RUNNING_JOBS` | 3 | Jobs at the same time. Read only at the first migration |
| `FACTORY_DEMO_REPO` | None | Repo to register at the first migration |
| `FACTORY_KEPT_SANDBOX_MS` | 3 days | How long a failed job keeps its sandbox |
| `FACTORY_ARCHIVE_AFTER_DAYS` | 7 | Days until a finished job is archived |
| `FACTORY_RETENTION_DAYS` | 90 | Days until an archived timeline is deleted |
| `TEST_DATABASE_URL`, `SKIP_DB_TESTS` | None | Tests only |

### Removed

- All `RENDER_*` variables, `BUN_VERSION`, `FACTORY_WORKFLOW_SLUG`, `FACTORY_WORKFLOW_NAME` and `FACTORY_WEB_NAME`.
- `FACTORY_PUBLIC_URL`. `BETTER_AUTH_URL` is enough in one app.
- `FACTORY_OWNER_GITHUB_LOGIN` and `FACTORY_OWNER_GITHUB_ID`. `FACTORY_OWNER_EMAIL` replaces them.
- `ANTHROPIC_API_KEY`, if AI Gateway replaces the model proxy.

### Not environment variables

You enter these in the dashboard. The factory encrypts them and stores them in the database: the GitHub App keys, the Claude and Codex credentials, the Slack and Linear connections, and the secrets of each repo.

## 7. Plan and cost

### Limits by Vercel plan

| Limit | Hobby | Pro | Factory need |
|---|---|---|---|
| Step length | 300 s | 800 s | 5 to 10 minutes |
| Sandbox session | 45 min | 24 h | 3 hours |
| Cron | Once per day | Once per minute | Once per minute |

Hobby is not enough.

### Prices

| Item | Price |
|---|---|
| Vercel Sandbox CPU | $0.128 per active CPU hour |
| Vercel Sandbox memory | $0.0212 per GB per hour |
| Vercel snapshot storage | $0.08 per GB per month |
| Vercel Workflows | $0.02 per 1,000 events, plus $0.50 per GB written |
| Neon Launch compute | $0.106 per CU-hour |
| Neon database storage | $0.35 per GB per month |
| Neon object storage | $0.023 per GB per month |
| AI Gateway | Provider price, no markup |

My estimates:

- **Neon:** about $20 per month. This assumes 0.25 CU that never sleeps (0.25 × 730 hours × $0.106).
- **Sandbox:** about $0.15 per agent hour. This assumes 4 GB of memory and half a CPU active on average.
- **Models:** tokens will probably be the largest cost. This does not change with the move.

The Vercel Pro seat price is not included, because I did not check it.

## 8. Risks

| Risk | Effect | What to do |
|---|---|---|
| Splitting long tasks adds errors | Lost or repeated work | Keep the existing crash tests and run them against the new steps |
| Processes end between turns | Some repos need a restart step | Run a start command from the recipe at each turn |
| Experimental start keys | The API can change | Pin the version, or use a Postgres table |
| Test migration hides errors | A test passes but checks less | Compare the number of tests before and after |
| Dashboard and pipeline share one app | A dashboard bug could reach agent keys | Keep the lint rules. Only invited users. Split the app later if needed |
| Development uses the production database | Jobs run twice, data is damaged | A separate Neon branch and address for each Vercel environment |
| Email does not arrive | Nobody can sign in, because there is no other way | Verify the domain, log send errors, and add the emergency command |
| Cost tracking changes | Wrong numbers on the dashboard | Compare with the gateway report |
| Dependence moves from Render to Vercel | The same problem later | Keep both interfaces |

## 9. Recommended order

*Status on 2026-12-25:*

| Step | Status |
|---|---|
| 0. Small proof | **Open.** Nothing has run on a real Vercel project yet |
| 1. Node.js | Code done |
| 2. Prepare | Code done |
| 3. Neon | Code done |
| 4. Pipeline and sandboxes | Code done, proven with fakes and Neon only |
| 5. AI Gateway | Code done, proven with fakes only |
| 6. Clean up | Code done |
| Live tests (`VERCEL_LIVE_TESTS=1`) | **Open.** Run them before the first real use: step 8 of [the deployment guide](../deployment.md#8-prove-the-sandbox-against-real-vercel) |

0. **Small proof.** On Vercel Pro, run one real agent turn in a sandbox, follow it in short steps, then stop and restart the sandbox. Confirm that the plan includes the network allow-list.
   *Postponed on 2026-12-25, because no Vercel Pro project is connected yet. The steps go on with fakes and Neon. Each test that needs a real Vercel project goes behind one switch, `VERCEL_LIVE_TESTS=1`, which is off by default. Run this proof and those tests before the first deployment.*
1. **Node.js.** Move the packages, scripts and tests from Bun to Node.js, pnpm and the Node.js test runner.
2. **Prepare.** Remove Render names from the interfaces: ID formats, groups, environment variables and prices. Behavior does not change. Then replace GitHub sign-in and passkeys with the email code, and add the GitHub connection to the account page.
3. **Neon.** Connect to Neon with a direct and a pooled address.
4. **Pipeline and sandboxes.** Make the agent image and the Vercel Sandbox adapter. Split the long tasks. Move the pipeline into the Next.js app and add the timer route.
   *Result: a full factory on Vercel, without Render.*
5. **AI Gateway.** Move Claude and Codex API use. Rebuild cost tracking.
6. **Clean up.** Delete `render.yaml`, the Render code, the branding and the old docs.

Step 4 is the largest. Divide it into smaller changes: first the image and the adapter, then one task at a time, with `runTurn` last.

## 10. Decisions

All decisions were confirmed on 2026-12-22.

| Topic | Decision |
|---|---|
| Hosting | Cloud only. A fully local factory is dropped for now. No local Docker, database or Redis |
| App | One Next.js app for the dashboard and the pipeline |
| Runtime | Node.js. Change it first, as a separate step |
| Database | One Neon database for production |
| Sign-in | Better Auth with an email code only |
| Who can sign up | Only the owner and invited emails |
| Sign-in emails | Nylas |
| GitHub | A connection on the account page, not a way to sign in |
| Repos | Only the owner connects them. One team, not many separate customers |
| Agents | Claude and Codex. No Cursor and Grok for now |
| Neon buckets | Not now |

## 11. What I did not check

- Nothing was built or run, so all sizes and cost estimates are not proven.
- Whether the Workflow SDK finds workflows in a workspace package.
- Whether Nylas Transactional Send has sending limits. The docs page does not say.
- Which Vercel plans include the sandbox network allow-list and key injection. The docs page does not say.
- The exact gaps in the S3 support of Neon.
- Speed. For example, how fast a stopped Vercel sandbox starts again with a large repo.

## 12. Sources

**Vercel**
- [Functions limits](https://vercel.com/docs/functions/limitations) and [duration](https://vercel.com/docs/functions/configuring-functions/duration)
- [Workflows pricing](https://vercel.com/docs/workflows/pricing)
- [Sandbox pricing](https://vercel.com/docs/vercel-sandbox/pricing), [snapshots](https://vercel.com/docs/sandbox/concepts/snapshots), [persistent sandboxes](https://vercel.com/docs/sandbox/concepts/persistent-sandboxes), [firewall](https://vercel.com/docs/sandbox/concepts/firewall) and [authentication](https://vercel.com/docs/sandbox/concepts/authentication)
- [Container registry](https://vercel.com/docs/container-registry)
- [Cron pricing and limits](https://vercel.com/docs/cron-jobs/usage-and-pricing)
- AI Gateway: [Claude Code](https://vercel.com/docs/ai-gateway/coding-agents/claude-code), [Codex](https://vercel.com/docs/ai-gateway/coding-agents/openai-codex) and [pricing](https://vercel.com/docs/ai-gateway/pricing)

**Workflow SDK**
- [Local World](https://workflow-sdk.dev/worlds/local)
- [Start keys](https://workflow-sdk.dev/docs/foundations/idempotency) and [World settings](https://workflow-sdk.dev/docs/configuration/worlds)

**Nylas**
- [Transactional Send](https://developer.nylas.com/docs/v3/getting-started/transactional-send/) and [send from a mailbox](https://developer.nylas.com/docs/v3/email/send-email/)

**Better Auth**
- [Email OTP plugin](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/plugins/email-otp.mdx)
- [Linked accounts](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/concepts/users-accounts.mdx) and [options](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/reference/options.mdx)

**Neon**
- [Connection pooling](https://neon.com/docs/connect/connection-pooling), [compatibility](https://neon.com/docs/reference/compatibility) and [scale to zero](https://neon.com/docs/introduction/scale-to-zero)
- [Plans](https://neon.com/docs/introduction/plans)
- [Object Storage](https://neon.com/docs/storage/overview). Status: [one source says generally available](https://datapace.ai/blog/neon-object-storage-branch-fork), [another says beta](https://daily.dev/posts/building-neon-object-storage-o1dc0zj6r)

**This repo**
- [Architecture](../architecture.md), [turn contract](../turn-contract.md) and [tech stack](../tech-stack.md)
