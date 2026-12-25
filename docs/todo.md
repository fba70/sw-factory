# To do: deploy, test and tune

Status on 2026-12-25: the code is done. Its tests pass with fakes and Neon. Nothing has run on a real Vercel project yet.

This is the list of work that remains. [deployment.md](deployment.md) and [acceptance.md](acceptance.md) hold the full instructions, and this page gives the order and the proof for each step. Do the parts in order. Mark a box only when its **Done when** is true. Delete this file when every box is marked.

**Who** is `Owner` for work that needs your accounts or your money, and `Agent` for work a coding agent can do in the repo.

## 1. Before Vercel

- [ ] **1.1 Commit and push the current work.** Owner.
  Done when: `git status` is clean and GitHub shows the commit on `main`.
- [ ] **1.2 Decide about the license files.** Owner.
  `LICENSE` and `THIRD_PARTY_NOTICES.md` were deleted. The repo contains MIT code from Jan Marshal and from Render, and the MIT license says its text must stay with copies of that code. Recommended: restore both.
  Done when: the files are back, or you decided to leave them out.
- [ ] **1.3 Give CI a test database.** Owner.
  Make a separate Neon project or branch, never the production database. Then run `gh secret set TEST_DATABASE_URL --repo <github-owner>/<github-repo>` with its direct address.
  Done when: the **CI** workflow is green on `main`. Run one CI job at a time: two runs on one Neon server can disturb each other.
- [ ] **1.4 Prove the sign-in mail.** Owner, then Agent if it fails.
  The code email did not arrive in the last local test. Nobody can sign in without it. Start `pnpm dev`, sign in at http://localhost:3001, and read the server log and the Nylas log.
  Done when: a code arrives in a real mailbox, not in spam, and signs you in. `pnpm run owner:code` is only the emergency way in, for the owner.
- [ ] **1.5 Update the Vercel CLI.** Owner.
  Run `pnpm add -g vercel@latest`. Version 65 has no `vercel oidc-policies` command.
  Done when: `vercel oidc-policies --help` works.

## 2. Deploy

Each step is a section of [deployment.md](deployment.md).

- [ ] **2.1 Production database** (step 2). Owner.
  Done when: you have the pooled and the direct address of an empty database.
- [ ] **2.2 Vercel Pro project** (step 3). Owner.
  Done when: the root directory is `apps/web`, Node.js is `24.x`, Fluid Compute is on, and Git is not connected yet.
- [ ] **2.3 Agent image** (step 4). Owner. **First real run:** this image was never built.
  Done when: the **Agent image** workflow is green and the registry shows the image as **Ready**.
- [ ] **2.4 GitHub OAuth app** (step 5). Owner.
  Done when: its callback is `<factory-url>/api/auth/callback/github`.
- [ ] **2.5 Environment variables** (step 7). Owner.
  Done when: every required variable is set for **Production** only, and `FACTORY_ENCRYPTION_KEY` is in your password manager.
- [ ] **2.6 Budget on the AI Gateway key.** Owner. Only if you use `AI_GATEWAY_API_KEY`.
  The factory has no spending limit of its own, and code in a sandbox that uses the gateway can call any of its models.
  Done when: the key has a budget in Vercel.
- [ ] **2.7 Live sandbox tests** (step 8). Owner. **First real run**, costs a little money.
  They prove that a sandbox starts from the image, keeps its files after a stop, reaches only the allowed hosts, gets the key header from the firewall, and starts from a snapshot. They also prove that the agent stays in its limits.
  Done when: both commands of step 8 pass and the Vercel token is deleted. If one fails, do not deploy.
- [ ] **2.8 First deployment** (step 9). Owner.
  From here, each push to `main` deploys and migrates the database.
  Done when: the build is green and `<factory-url>` shows the sign-in page.
- [ ] **2.9 Setup in the dashboard** (step 10). Owner.
  Add only a test repo. When it has no recipe (`.factory/setup.json`), the factory starts a first job at once to write one, and that costs model money. Set the repo's **Autonomy** right after you add it (3.2).
  Done when: every required step on **Setup** is marked complete and one test repo is `Ready.` on **Repositories**.

## 3. Test on the real system

Use a test repo, not a product repo, until this part is done. Read the [target repo requirements](architecture.md#target-repo-requirements) before you connect a repo.

- [ ] **3.1 Basic checks** (step 11 of the guide). Owner.
  Done when: the timer answers 200 each minute, no section of **Health** is red, and the board updates in two windows.
- [ ] **3.2 Set the autonomy of each repo, before its first job.** Owner.
  A new repo starts at `Auto`: the factory merges a pull request on its own when its checks pass. Recommended for the first weeks: `Trial` on **Repositories**. The factory then says when it would merge, and a person presses Merge. The acceptance kit needs `Auto` on the demo repo.
  Done when: each repo has a level you chose on purpose.
- [ ] **3.3 One small job, by hand.** Owner.
  Done when: a one-line change goes from the form to a pull request, and the agent's lines appear live on the job page.
- [ ] **3.4 Controls, by hand.** Owner.
  On one job, try a steer, a stop, a take over, a command, a hand back and a retry. Open **Diff** and **Files** while the job runs.
  Done when: each action shows its result on the job page. A cancelled task may finish its current part first, which can take some minutes.
- [ ] **3.5 Each way to pay for a model.** Owner.
  Run one small job for each one you will use: Claude subscription, ChatGPT subscription, API key, AI Gateway.
  Done when: each job reaches a pull request and **Spend** shows its cost. A Codex turn that is killed shows no cost. That is known.
- [ ] **3.6 Prepare the acceptance kit.** Owner.
  Follow the [demo repo preconditions](acceptance.md#demo-repo-preconditions) and set the [secrets and variables](acceptance.md#secrets-and-variables). Set `ACCEPTANCE_REPO` to your own repo. The built-in default is the original author's private repo.
  Done when: a dry run prints the steps, and the first live scenario passes its first step.
- [ ] **3.7 Normal scenarios.** Owner starts them, Agent fixes what fails. Costs model money.
  Run them one at a time:

  | Scenario | Proves | Time |
  |---|---|---|
  | `harnesses` | Claude and Codex each reach a merged pull request | 30 to 60 minutes |
  | `takeover` | A person can take a job over and give it back | 30 to 60 minutes |
  | `revert` | A merge that breaks `main` is reverted once | up to 2 hours |
  | `wait-resume` | An answer after 24 hours goes on in the same session | 24 hours, plus 30 to 60 minutes |

  Done when: all four pass.
- [ ] **3.8 Crash scenarios.** Owner starts them, Agent fixes what fails. Costs model money.
  There are 13: eight `crash-task-*`, three `crash-command-*` and two `crash-sandbox-*`. Each takes about 30 to 90 minutes. Start with `crash-sandbox-stop` and `crash-task-cancel-run`, because they depend most on how Vercel behaves. Let no other job run.
  Done when: every job merges exactly once and every audit that ran passed.
- [ ] **3.9 Linear and Slack.** Owner. Only if you will use them.
  Done when: a labeled Linear issue becomes a job, and a Slack notification appears and is resolved.
- [ ] **3.10 Rollback drill.** Owner.
  Done when: you rolled back one deployment, the dashboard worked, and you promoted the new one again.

## 4. Tune

Do not change these before part 3 passes. The start values are choices, not measurements on Vercel. Run about 10 real jobs, write down what you see, then change one value at a time.

| What to look at | Start value | Where to change it | Change it when |
|---|---|---|---|
| Jobs at the same time | 3 | **Settings** | Jobs wait for a slot while cost and **Health** are fine |
| Default agent and model | The built-in default | **Settings**, or per repo on **Repositories** | Another one gives good pull requests for less |
| Compute rate for the cost estimate | About $0.34 an hour | **Settings** | It differs from the Vercel invoice |
| Sandbox size | 2 CPUs, 4 GB | `SANDBOX_BILLING` in `packages/core/src/usage.ts` | Builds run out of memory, or the CPU is always busy |
| Warm snapshots | On, one per repo | The repo's `.factory/setup.json` | A job spends minutes on setup |
| Length of one part of a task | 5 minutes, plus one call of up to 7 | `packages/core/src/task-run.ts` | Function calls end at the 800-second limit |
| Fix rounds: CI, conflict, review | 3, 3, 5 | `JOB_LIMITS` in `packages/core/src/job-steps.ts` | Jobs stop just before they succeed, or repeat with no progress |
| Turns for each attempt | 15 | `JOB_LIMITS` | The same |
| Sandbox kept after a failure | 3 days | `FACTORY_KEPT_SANDBOX_MS` | Storage costs too much, or you need more time to look |
| Finished job archived, then deleted | 7 and 90 days | `FACTORY_ARCHIVE_AFTER_DAYS`, `FACTORY_RETENTION_DAYS` | The database grows too fast |

- [ ] **4.1 Record a baseline.** Owner and Agent.
  For about 10 jobs, note: time to the first agent line, time to resume a stopped sandbox, total time, cost, and whether it merged with no help.
  Done when: the numbers are in this file.
- [ ] **4.2 Compare cost.** Owner.
  Done when: **Spend** agrees with the Vercel and AI Gateway invoices closely enough for you, or the compute rate is corrected.
- [ ] **4.3 Check the fixed cost.** Owner.
  The timer asks the database for work each minute, so Neon does not sleep.
  Done when: you know the monthly cost with no jobs, and you accept it.
- [ ] **4.4 Tune with the table above.** Agent changes code values, Owner changes settings.
  Done when: each change has a before and an after number.

## 5. Finish

- [ ] **5.1 Turn on the nightly check.** Owner. Costs money each night.
  Set `ACCEPTANCE_ENABLED` and `ACCEPTANCE_NIGHTLY` to `true`.
  Done when: one nightly run passed, or you decided not to pay for it.
- [ ] **5.2 Prove a restore.** Owner.
  Done when: you restored the database to an earlier time in a separate Neon branch, and `pnpm run db:rebuild --check` passed on that branch.
- [ ] **5.3 Invite the team.** Owner.
  Done when: one invited person signed in and filed a job.
- [ ] **5.4 Correct the docs.** Agent.
  Remove "has not yet run on a real Vercel project" from [architecture.md](architecture.md), [deployment.md](deployment.md) and [acceptance.md](acceptance.md), and from the `verify` skill. Fix each step of the guide where you had to guess.
  Done when: the docs describe what the real system does.

## If a step fails

1. Stop. Do not go on to the next step.
2. Copy the error, the step number and the time. For a failed job, also copy its address. Remove passwords and keys from the text.
3. Look at the project's **Logs** and **Workflows** in Vercel, and at **Health** in the dashboard.
4. Give all of it to the agent. After the fix, do the failed step again from its start.
