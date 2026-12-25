<h1 align="center">Software Factory V2</h1>

<p align="center"><b>Coding agents that turn your team's tickets into pull requests, while you watch.</b></p>

<p align="center">
  <a href="docs/deployment.md"><img src="https://img.shields.io/badge/deploy-your%20own%20factory-000000?style=flat-square" alt="Deploy your own factory" height="32"></a>
  &nbsp;
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0057FF?style=flat-square" alt="MIT License" height="32"></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">
  <img alt="A job in the dashboard: the agent's plan, its live activity, the diff and the cost so far" src="docs/images/hero-light.png">
</picture>

You file a ticket from the dashboard, label a GitHub or Linear issue `factory`, or type `/factory` in Slack. Within a minute the factory starts a fresh [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox) for it, clones the repo on its own branch, and runs a coding agent there: Claude Code or Codex. The agent plans, implements and verifies the change. Every step, tool call and dollar streams live to the dashboard. When the agent needs a decision, the question lands in your Inbox (and in Slack or on the Linear issue), and the agent continues once you answer. You can steer it mid-run, or take the job over yourself.

When the work is done, the factory pushes the branch and opens a pull request. In a repo you set to **Auto**, it merges the PR once your required checks are green and the agent is confident it built what the ticket asked for, and reverts the merge if it turns `main` red. Everything else is handed to you to review and merge.

<p align="center"><img src="docs/images/live-run.gif" alt="A job running live: the plan fills in, tool calls stream in, the cost ticks up" width="900"></p>

## The whole factory

The factory is one [Vercel](https://vercel.com) project and one [Neon](https://neon.com) database, both in your own accounts. Follow the numbers for one ticket's path to a merged pull request.

```
 GitHub, Linear, Slack                 Browser
          │ 1 webhooks                    ▲ 6 live updates, answers, steers
          ▼                               ▼
 ┌─────────────────── one Vercel project (apps/web) ───────────────────┐
 │  Dashboard and webhooks      3 Timer        4, 7, 8 Pipeline         │
 │  Next.js                     Vercel Cron    Vercel Workflows         │
 └──────────┬─────────────────────────────────────────┬────────────────┘
            ▼ 2 events                                ▼ commands and files
      Neon Postgres  ◀──────── 5 agent lines ──  Vercel Sandbox, one per job attempt
      event log and projections                  driver ⇄ Claude Code or Codex
```

1. **A ticket arrives.** The dashboard form, a GitHub or Linear webhook, or a Slack command reaches the Next.js app.
2. **It is recorded as events.** Every step of every job is an event in Postgres. The board, the timeline and the spend are folds of that log, and Postgres tells the open dashboards about each new event.
3. **The timer wakes due jobs.** Once a minute it asks whether anything is due. Only then does it start the `reconcile` task, which finds the due jobs and dispatches them.
4. **The pipeline runs a turn.** `runTurn` starts or resumes the job's sandbox, and a small driver inside it runs the agent over ACP. A turn can last hours. It runs as many short slices, one function call each.
5. **The sandbox reports back.** The pipeline follows the driver's log and stores each line in the event log once.
6. **You watch and step in.** The board and the job page update live. Answers, steers and takeovers go back as intents that the pipeline acts on.
7. **`openPr` pushes the branch** and opens the pull request with the factory's GitHub App.
8. **Merge.** The factory merges when CI is green and the repo allows it, or hands the PR to you.

## A tour

<table>
  <tr>
    <td width="50%"><b>Home</b><br>What needs you, what is running, and a composer to file the next job.</td>
    <td width="50%"><b>Board</b><br>Every job by stage. Cards update live as agents move.</td>
  </tr>
  <tr>
    <td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png"><img alt="Home" src="docs/images/home-light.png"></picture></td>
    <td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.png"><img alt="The jobs board" src="docs/images/board-light.png"></picture></td>
  </tr>
  <tr>
    <td><b>Diff</b><br>The branch's changes, file by file, while the agent is still working.</td>
    <td><b>Inbox</b><br>Questions, PRs to review and failures, each with its one action.</td>
  </tr>
  <tr>
    <td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/diff-dark.png"><img alt="The diff of a job" src="docs/images/diff-light.png"></picture></td>
    <td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/inbox-dark.png"><img alt="The Inbox" src="docs/images/inbox-light.png"></picture></td>
  </tr>
  <tr>
    <td><b>Spend</b><br>What every job, repo and harness cost, by day.</td>
    <td><b>Health</b><br>Webhooks, harnesses, the timer, sandboxes and snapshots at a glance.</td>
  </tr>
  <tr>
    <td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/spend-dark.png"><img alt="Spend" src="docs/images/spend-light.png"></picture></td>
    <td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/health-dark.png"><img alt="Health" src="docs/images/health-light.png"></picture></td>
  </tr>
</table>

## What you get

- **Two agents, your logins.** Claude Code and Codex, each with an API key or your own subscription sign-in, or through Vercel AI Gateway with no saved login. Pick a default per factory, per repo or per job.
- **Tickets from where your team already works.** The dashboard, GitHub issues, Linear issues and Slack.
- **One sandbox per job.** Each job attempt gets its own Vercel Sandbox from a pinned agent image. A warm snapshot per repo makes setup fast.
- **Watch it live.** The plan, every tool call, the diff and the running cost, pushed to the page as they happen.
- **Step in at any point.** Answer a question, steer the agent mid-turn, interrupt it, or take the job over and finish it yourself.
- **Merges you can trust.** Per repo autonomy (**Off**, **Trial**, **Auto**). Auto merges only green, conflict-free PRs the agent is confident about, and reverts a merge that turns `main` red. Trial records what it would have done.
- **Every step on the record.** An append-only event log you can replay. The board, the timeline and the spend are rebuilt from it.
- **Your team, your account.** Invite members by email, with roles. Sign in with a six-digit code sent to your address. Credentials are sealed with a key that only your Vercel project holds.

## The pieces

| Piece | Runs on | What it does | Where |
|---|---|---|---|
| Dashboard | Next.js on Vercel | The board, job pages, Inbox, settings, and the GitHub, Linear and Slack webhooks. | [`apps/web`](apps/web) |
| Pipeline | Vercel Workflows, in the same project | One task per pipeline step: `advanceJob`, `runTurn`, `openPr`, `reconcile` and more. The only code that moves job state. | [`packages/pipeline`](packages/pipeline) |
| Timer | Vercel Cron | Starts the `reconcile` task in a minute when something is due. It does no work itself. | [`packages/pipeline/src/reconcile`](packages/pipeline/src/reconcile) |
| Event store | Neon Postgres | The append-only event log, its projections, and live updates to the dashboard. | [`packages/db`](packages/db) |
| Driver | Vercel Sandbox | Runs inside each job's sandbox and drives the agent over ACP. | [`packages/driver`](packages/driver) |
| Domain | – | Pure logic: stages, the job and turn state machines, merge decisions. | [`packages/core`](packages/core) |

[docs/architecture.md](docs/architecture.md) explains how they fit together, and [prd.md](prd.md) says what the product does and what is out of scope.

## Use it

- **File a job.** Type it into the composer on Home, add the `factory` label to a GitHub or Linear issue, or run `/factory <what to do>` in Slack.
- **Answer.** When an agent asks, the question shows in your Inbox, on Home and on the job. Reply there, in Slack or on the Linear issue.
- **Steer or take over.** On a running job, type into the steer box to redirect the agent, or press **Take over** to drive the job yourself.
- **Review.** A PR the factory doesn't merge on its own waits in your Inbox. Merge it from the dashboard or on GitHub.
- **Tune it.** **Settings** sets the default harness and model and how many jobs run at once. Each repo on **Repositories** sets its own autonomy, harness and cap.

## Deploy your factory

[docs/deployment.md](docs/deployment.md) is the full guide, step by step. **The factory has not yet run on a real Vercel project.** The code and its tests are done, and the live checks are open. Do the live sandbox test in that guide before you give the factory real work.

You need:

- a Vercel account on the **Pro** plan (the timer runs each minute, and a pipeline step can take minutes),
- a Neon project,
- a GitHub account that can install apps on your repositories,
- a [Nylas](https://www.nylas.com) account, which mails the sign-in codes,
- a credential for at least one agent: an Anthropic or OpenAI key, a Claude or ChatGPT subscription, or a Vercel AI Gateway key.

In short:

1. Create the Neon database and a Vercel project with the root directory `apps/web`.
2. Build the agent image with the **Agent image** GitHub workflow.
3. Create a GitHub OAuth app. People connect their GitHub account through it. It signs nobody in.
4. Set the environment variables. [`.env.example`](.env.example) lists each one.
5. Run the live sandbox test, then deploy. A production build also migrates the database.
6. Sign in with the owner's email address and open **Setup**. It lists the steps that are left and ticks each one off.

<details>
<summary><b>Why there is a GitHub OAuth app and a GitHub App</b></summary>

The OAuth app proves which GitHub user a signed-in person is. The GitHub App gives the factory access to your repositories. The App is private to your account, so the people you invite could not authorize it. [Why GitHub accounts connect through an OAuth app](docs/architecture.md#why-github-accounts-connect-through-an-oauth-app) has the details.

</details>

<details>
<summary><b>Running the factory day to day</b></summary>

- **Settings › General** sets the default harness, the default model and how many jobs run at once. A repository on **Repositories** can set its own default harness and model and its own cap on running jobs. `FACTORY_MAX_RUNNING_JOBS` only seeds the first value.
- **Health** shows whether webhooks arrive, harnesses are connected, the timer runs each minute, and how the warm snapshots built. Every signed-in member can open it.
- A merged or failed job is archived 7 days after its last move, once no inbox item is left for it, and leaves the board. An archived job loses its timeline 90 days later and keeps a summary and its spend. Change the windows with `FACTORY_ARCHIVE_AFTER_DAYS` and `FACTORY_RETENTION_DAYS`.
- Keep a copy of `FACTORY_ENCRYPTION_KEY` outside Vercel. The factory seals provider credentials and the GitHub App's private key with it. If the key is lost, every sealed credential is lost with it.

</details>

## Security model

- **The sandbox is untrusted.** Agent code runs in its own Vercel Sandbox per job attempt. The driver inside it never sees the database, the GitHub write token or the AI Gateway key. The platform's firewall adds that key to requests outside the sandbox.
- **Secrets stay sealed.** Provider credentials and the GitHub App key are encrypted with `FACTORY_ENCRYPTION_KEY`. Lint keeps dashboard code from unsealing them.
- **Every action checks who you are.** Every server action authorizes first. Only the owner changes how much the factory may merge on its own.
- **Merges have hard limits.** The factory merges only its own PRs against `main`, with green required checks and no foreign commits, and never a change to `.github/` or the repo's recipe without you.

## Develop locally

[AGENTS.md](AGENTS.md) lists the commands, the repo layout, and the rules the code does not show. Start there.

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run lint
pnpm test
```

`pnpm test` needs a Postgres server: `TEST_DATABASE_URL`, or `DATABASE_URL_UNPOOLED` from `.env.local`. To run the dashboard and the pipeline against a disposable factory on your machine, use the [verify skill](.claude/skills/verify/SKILL.md). It needs no Vercel or GitHub account and calls no model. `.env.example` lists every environment variable and whether it is required.

## License

Software Factory V2 is released under the [MIT License](LICENSE). Built on [Vercel](https://vercel.com) and [Neon](https://neon.com).

Parts of `packages/db`, `packages/sandbox`, and `packages/github` are adapted from [render-examples/software-factory](https://github.com/render-examples/software-factory), under its MIT License. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) has the details.
