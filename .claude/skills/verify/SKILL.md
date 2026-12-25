---
name: verify
description: Start a disposable Software Factory (its own Neon database, a fake mail service and the built Next.js dashboard), sign in as the owner, drive the dashboard in Playwright, and prove behavior from the page and the event log. Use after changing the dashboard, a server action, live feeds, auth, or projections, and before calling such a change done.
---

# Verify Software Factory

This skill proves a change in the running app, the way the owner uses it. Unit tests are not enough for a change that touches the dashboard, a stream, auth, or the turn pipeline.

Run the cheap proof first, from the repo root:

```sh
pnpm run typecheck && pnpm run lint && pnpm test
```

Then drive the app. Every path below is relative to the repo root.

**The pipeline does not run here yet.** It moves to Vercel Workflows in step 4 of [the plan](../../../docs/analysis/render-to-vercel-neon.md). Until then a run has the dashboard only: a job can be filed and stays `queued`. A check that needs a turn exits 2 at once and says so. Report such a path as not verified.

## What runs

`up.ts` starts:

- A database of its own, `sf_verify_<epoch seconds>_<id>`, on the Neon server that the tests use (`TEST_DATABASE_URL`, or `DATABASE_URL_UNPOOLED` from `.env.local`). It drops `sf_verify_` databases older than 12 hours and touches no other.
- `scripts/fake-mail.ts`, which plays Nylas on a loopback port and writes each mail to `.verify/current/mails.jsonl`. No mail leaves the machine.
- `next start` for `apps/web`, built from the current tree.

The run differs from the deployed factory in these ways:

- Nothing listens on the workflow port, so each start fails at once with `fetch failed` in `logs/web.log`. The job stays `queued`.
- GitHub is `FakeGitHub`, served by `scripts/fake-github.ts` while a check runs. PRs, CI and merges never happen. A person's GitHub connection is faked in the check's process.
- Slack and Linear are never called. `scripts/fake-identity.ts` and `scripts/fake-linear.ts` serve fakes while a check runs, and `slack.ts` runs `connectSlack` in its own process against `FakeSlack`.

Prove the rest on the deployed factory (see Production checks).

## Launch

```sh
node --import tsx .claude/skills/verify/scripts/up.ts
```

It takes about 20 s and is ready when it prints `verify: up`. On failure it names the log to read, and cleans up. One run per checkout, because runs share `apps/web/.next`; use a separate git worktree for a second one. `VERIFY_SKIP_WEB_BUILD=1` reuses the last `next build`: use it only when nothing the dashboard imports changed. If Playwright has no browser, run `pnpm exec playwright install chromium` once.

**Never print `.verify/current/env`, or a value from it.** It holds the database address with its password. Scripts read it with `runEnv()`.

## Doctor

```sh
node --import tsx .claude/skills/verify/scripts/doctor.ts
```

Read-only. Run it first whenever anything looks wrong. A `WARN` line means the build is older than the working tree: run `down.ts` and `up.ts` before you trust a result.

## Drive

Sign-in is already done. The owner is `octocat@example.com`, and `.verify/current/owner.json` holds the session as Playwright storage state. The member that checks invite is `hubot@example.com`: `joinHubot(owner)` in `scripts/people.ts` invites hubot and signs hubot in, and `openDashboard(check, { as: "hubot" })` then drives as hubot. After `Sign out`, run `node --import tsx .claude/skills/verify/scripts/people.ts owner` to sign the owner in again.

Ready-made checks, in `checks/`. Each exits 0 only when every assertion held, and prints its evidence folder. Run one with:

```sh
node --import tsx .claude/skills/verify/checks/sign-in.ts
```

Run `setup` first, on a fresh run, then `webhook-setup`, which needs a run that no GitHub delivery has reached. The rest run in any order, one at a time: each clears the shared state it touches (hubot's seat, the settings, the Slack and Linear connections) with `scripts/fresh-state.ts`.

These work now:

| Check | Proves |
|---|---|
| `setup` | fresh run only: each step turns done from its row, the key backup button, a GitHub connection or the first job; the sidebar row goes away |
| `webhook-setup` | no GitHub delivery yet: fake GitHub → /setup/github-app Webhook card waits calmly, no Tick Active step → Reset webhook asks first → signed push → working |
| `sign-in` | signed out → mailed code → wrong, right and used code → no access: same page, no mail → "I have a code" → dark, 390 px → hubot invited, in, removed |
| `auth-gate` | signed out: pages redirect to /sign-in, streams and Lens answer 401, /api/health and the app icons are public |
| `sign-in-helper` | /settings/account: OAuth app addresses with copy buttons → Connect GitHub asks for the identity only → connected → Disconnect |
| `members` | invite, invite again, revoke → hubot joins → owner pages 404 → remove signs hubot out → activity → rebuild-check |
| `account-links` | fake Slack and Linear → Connect on /settings/account → linked → replay refused → wrong workspace → member links → signed-out start returns after sign-in |
| `settings` | save model and cap → row and one settings.changed → no-op and refused saves write nothing → New job preset → activity → member 404 → defaults put back |
| `repositories` | fake GitHub → add → disable → enable, one repo fact each → removal webhook disables, no fact → enable refused → /activity names the owner |
| `repo-policy` | add a repo → save autonomy, cap and default harness → row and one repo.policy_changed → no-op save → Require Bugbot review → a stale tab is refused, Reload keeps its edits over the current policy and saves → row and require_bugbot fact → New job preset → activity → member 404 and refused action → defaults put back, repo disabled |
| `slack` | /setup/slack: manifest → save credentials → connectSlack with the fake Slack → connected, checklist done → destination → signed /factory: composer, link prompt, 401 → /health lists the Slack deliveries |
| `health` | no readings → errors and owner fix links → delivery and stale, full readings → fresh readings → hubot sees the same, no fix links, no hook |
| `palette` | needs a job: cmd+k → recent jobs first → type a title → Enter opens the job → ? sheet → New job focuses the task box → ? in a field stays text, cmd+k still opens → theme action → 390 px |

These wait for step 4. They are ported to Node but have not run since:

| Check | Proves |
|---|---|
| `new-job` | composer → job page → live timeline → reload → turn ends → Home's Inbox link counts it → Inbox lists it; no repeated stream versions |
| `working-loader` | needs FACTORY_LOCAL_AGENT_DELAY_MS=3000: the working header under the timeline ticks its clock on screen, holds still while the panel is hidden, and empties its persistent status region once a stop is pending |
| `review` | turn running → files in the workspace → Diff tab tree → Viewed folds → two line comments survive a reload → J to the last file keeps it active → Review → Request changes stores one control.requested with the composed text → delivered |
| `takeover` | question → take over → command → hand back → answer resumes the session → interrupt → stop → activity |
| `onboarding` | fake GitHub with no recipe → add → onboarding job writing → Refresh files no second job → Stop → failed → job page Retry job → attempt 2 → writing |
| `recipe` | fake GitHub with a recipe → add → recipe ok → broken edit → Refresh recipe → invalid, last good kept → push webhook → new recipe |
| `recipe-setup` | recipe repos → job runs setup before turn 1 (marker in the sandbox) → failing setup fails the job with step and log → Inbox → rebuild-check |
| `recipe-checks` | recipe with checks + secret → turn ends → runChecks at the scratch head gets no secret, the failed check names it → Also available to recipe checks → second job's checks get it → Recipe checks panel, timeline row and board line, the printed value [redacted] → chk sandbox gone → rebuild-check |
| `secrets` | save a secret on /repos (Set, never the value) → setup gets it → printed value is [redacted] → missing required secret fails setup → no table holds the value → recipe checks start off, turning them on warns first → delete → save, checks and delete facts name the secret, no event holds the value, /activity rows |
| `warm-snapshot` | recipe read records warm_files → none → seeded ready, building, failed, stale-base rows → Rebuild starts buildWarmSnapshot, which refuses locally |
| `spend` | turn ends → end row shows its price → header and board card show model spend and ~$ compute, labeled Estimate → turn row keeps tokens → board and page agree → rebuild-check |
| `spend-page` | turn ends → /spend totals count the stored turns → By harness, model and repository → empty custom range → This month → rebuild-check |
| `jobs-list` | two jobs → /jobs newest first with spend → Stage and Source filters → custom range → row opens the job → claimed_at equals job.claimed → rebuild-check |
| `retention` | job stopped → retention task archives it → /jobs Archived, not Failed → prune → not listed, summary page keeps spend → /spend and spendSummary unchanged → rebuild-check |
| `linear-setup` | fake Linear → optional setup step → refused key fails with the reason → an outage ends in failed with the reason → Check again connects: one webhook, labels, default repo, key sealed → signed delivery 200, forged 401 → a refused new key waits as the candidate while the working key stays → step done |

`scripts/seed.ts`, which fills a run with varied jobs for design work, and `scripts/demo-seed.ts` wait too. `members` runs without the pipeline and names the part it left out. Step 4 has to start the pipeline in `up.ts` and set `VERIFY_PIPELINE=on` there.

Snapshot any page:

```sh
node --import tsx .claude/skills/verify/scripts/drive.ts /inbox inbox
```

For a new check, write a script under `.verify/current/` and import the helper by absolute path:

```ts
import { openDashboard } from "<repo>/.claude/skills/verify/scripts/drive";
const { page, capture, note, close } = await openDashboard("my-check");  // { as: "anonymous" } for signed out
await page.goto("/");                                                   // relative to VERIFY_BASE_URL
await page.getByRole("textbox", { name: "Task" }).fill("…");
await capture("after-fill", "main");                                    // .png and .aria.txt
note({ step: "filled" });                                               // proof.jsonl
await close();                                                          // writes trace.zip
```

Find elements by role and accessible name, as the feature files list them. Run `drive.ts` on the page to see the current ARIA tree before you guess a name. Job ids contain a colon, so build job URLs with `encodeURIComponent`.

Read the database through `db.ts`, which uses read-only transactions:

```sh
node --import tsx .claude/skills/verify/scripts/db.ts jobs
node --import tsx .claude/skills/verify/scripts/db.ts job <job-id>        # the projection row and every event in commit order
node --import tsx .claude/skills/verify/scripts/db.ts cursors <job-id>    # must print nothing
node --import tsx .claude/skills/verify/scripts/db.ts rebuild-check       # projections equal a replay of the log
node --import tsx .claude/skills/verify/scripts/db.ts sql "select …"        # a table, for reading
node --import tsx .claude/skills/verify/scripts/db.ts rows "select …"       # bare rows, for scripts
```

## Evidence

Every check invocation writes to its own folder, `.verify/runs/<run-id>/evidence/<check>/<HHMMSS>/`: screenshots, ARIA snapshots, `proof.jsonl`, `browser.log` (console, page errors, failed requests, HTTP 4xx and 5xx) and a Playwright `trace.zip` (`pnpm exec playwright show-trace <file>`). Server logs are in `.verify/runs/<run-id>/logs/`. Report the evidence folder with the result.

A proof meets these standards:

- It takes the owner's path, through the page. It does not call `submitIntent`, insert rows, or start tasks the page would not start.
- It captures the action and the state after it, not only the final screen.
- It checks the event log as well as the page. A timeline row that has no stored event, a repeated stream version, or a `rebuild-check` difference fails the proof, even when the page looks right.
- An empty `browser.log` is part of the proof. Read it.
- A check that cannot run its path because the local service lacks the task reports that path as not verified. It never claims the path through a different one.

## Cleanup

```sh
node --import tsx .claude/skills/verify/scripts/down.ts
```

It stops the two servers that `up.ts` started, by their stored process ids, drops the run's database, and deletes the settings and session files. It keeps `.verify/runs/<run-id>/` with the evidence, mails and logs. Run it after every run, failed ones too. `.verify/` is gitignored. Delete old runs by hand.

## Production checks

Run these only when the user asks. They use the deployed Render services, real sandboxes, the real demo repo `ski043/marshal-factory-demo` and model spend. Never point this skill's scripts at a production `DATABASE_URL`.

- Workflow ops tasks in `apps/workflows/src/index.ts`. Each has a zod input schema next to its function in `apps/workflows/src/ops/`. Start one with `render workflows start <workflow-slug>/<task> --input='[{…}]' --confirm -o json`. Find the slug with `render workflows list -o json`.
  - `smokeTurn` claims a dashboard job and dispatches its first turn. Its `crashAt` option kills the run at a named crash point (`apps/workflows/src/turn/crash.ts`). `auditTurn` compares that turn's sandbox log with its stored stream.
  - `jobState` reads a job's projection and offers. `smokeAnswer`, `smokeControl`, `smokeFollowUp`, `smokeRetry`, `smokeInbox`, `smokeTakeover` and `smokeCommand` act on a job as an operator.
- `apps/web/scripts/*-check.ts` (`activity`, `command`, `inbox`, `lens`, `retry`, `takeover`) run with `node --import tsx` against the production database. They need the variables that `apps/web/src/services.ts` reads, and print JSON lines.
- The signed-in dashboard on Render is the owner's own check. Do not automate a sign-in there.

The step-by-step live checks recorded so far are in `docs/turn-contract.md` and `docs/archive/`.

## Feature map

`features/README.md` lists each user-facing feature with its entry points, the recipe, the observable end state, and what is verifiable locally. Read the matching file before you drive a feature. When a feature changes, update its file in the same change.
