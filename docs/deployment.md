# Deployment

This guide takes you from nothing to a running factory. It is for a person who has not done it before. Do the steps in order. Plan about an hour. Most of the time is account setup.

> **Status on 2026-12-25: the factory has not yet run on a real Vercel project.** The code and its tests are done, and the tests use fakes in place of Vercel. Step 8 is the first proof against the real platform. Do not give the factory real work before step 8 passes.

## What you get

| Part | Where it runs |
|---|---|
| Dashboard, webhooks, pipeline and timer | One Vercel project, from `apps/web` |
| Database | One Neon project |
| Agents | Vercel Sandboxes, which the pipeline starts and stops |
| Agent image | Vercel Container Registry, in the same Vercel project |

[architecture.md](architecture.md) explains how the parts work together.

## What you need

- A Vercel team on the **Pro** plan. The Hobby plan is not enough: its functions stop after 300 seconds, its sandboxes after 45 minutes, and its cron jobs run once a day.
- A Neon account.
- A GitHub account. It must own the repository that holds this code, and it must be able to install an app on the repositories that the factory will work on.
- A Nylas account that can send mail. Sign-in works only with a code sent by mail, so without mail nobody can sign in.
- Access to a model: a Claude or ChatGPT subscription, an Anthropic or OpenAI API key, or a Vercel AI Gateway key.
- On your machine: Git, Node.js 24, pnpm and the newest Vercel CLI (`pnpm add -g vercel@latest`). Version 65 is too old, because it has no `vercel oidc-policies` command.

You do not need Docker.

## 1. Prepare the code

1. Put this repository in your GitHub account, as `<github-owner>/<github-repo>`. A private repository is fine.
2. Get a copy on your machine and install it:

   ```sh
   git clone https://github.com/<github-owner>/<github-repo>.git
   cd <github-repo>
   pnpm install --frozen-lockfile
   ```

## 2. Create the database

1. In Neon, create a project. Choose a region near the region your Vercel functions run in. Vercel's default is Washington, D.C. (`iad1`).
2. Open **Connect** and copy two addresses of the same database:
   - With connection pooling **on**: this is `DATABASE_URL`. Its host name contains `-pooler`.
   - With connection pooling **off**: this is `DATABASE_URL_UNPOOLED`.

The factory needs both. Page queries use the pooled address. Live updates, migrations and the pipeline use the direct one, because they need a connection that stays theirs.

Leave the database empty. The first deployment creates the tables.

The timer asks the database for due work once a minute, so the database does not go to sleep. Expect a small constant cost.

## 3. Create the Vercel project

Create the project empty and connect GitHub last, so nothing deploys before the settings are ready.

1. Sign in and create the project:

   ```sh
   vercel login
   vercel project create <vercel-project>
   vercel link --project <vercel-project>
   ```

   Run these at the root of the repository. `vercel link` writes a `.vercel` folder. Do not commit it.
2. In the Vercel dashboard, open the project's **Settings**, then **Build and Deployment**:
   - **Root Directory**: `apps/web`. Keep the option that includes files outside the root directory on, because the app uses the packages beside it.
   - **Node.js Version**: `24.x`.
   - Leave the build command and the framework alone. `apps/web/vercel.json` sets them, together with the timer.
3. In **Settings › Functions**, check that **Fluid Compute** is on. The pipeline needs function calls of up to 800 seconds.
4. In **Settings › Deployment Protection**, use **Standard Protection**. It leaves the production address open. With **All Deployments**, GitHub, Linear and Slack could not deliver their webhooks.
5. In **Settings › Domains**, note the production address, such as `https://<vercel-project>.vercel.app`, or add your own domain. The rest of this guide calls it `<factory-url>`. Write it without a slash at the end.

## 4. Build the agent image

Every sandbox starts from this image. GitHub builds it and pushes it to your Vercel project's container registry. It signs in with a short-lived token (OIDC), so you store no Vercel password in GitHub.

1. Allow the repository to push. Run this once:

   ```sh
   vercel oidc-policies create --app vercel-container-registry --name push-agent-image \
     --issuer https://token.actions.githubusercontent.com \
     --claim aud=https://github.com/<github-owner> \
     --claim repository=<github-owner>/<github-repo> \
     --access read-write --project <vercel-project>
   ```

2. In the GitHub repository, open **Settings › Secrets and variables › Actions › Variables** and add two variables:

   | Name | Value |
   |---|---|
   | `VERCEL_TEAM_ID` | The team ID, `team_…`. It is in the Vercel team's **Settings › General**. |
   | `VCR_REPOSITORY` | `vcr.vercel.com/<vercel-team>/<vercel-project>/factory-agent` |

3. In GitHub, open **Actions › Agent image › Run workflow**.
4. When it is green, open the run's summary. Copy the line that starts with `FACTORY_SANDBOX_IMAGE=`.
5. Wait until the image shows **Ready** in the project's container registry in Vercel. A sandbox cannot start from it before that.

[The image's README](../packages/sandbox/provision/README.md) has more, such as a build without GitHub Actions.

## 5. Create the GitHub OAuth app

People prove which GitHub user they are through this app. It signs nobody in. [Why GitHub accounts connect through an OAuth app](architecture.md#why-github-accounts-connect-through-an-oauth-app) has the reason.

1. In GitHub, open **Settings › Developer settings › OAuth Apps › New OAuth App**.
2. **Homepage URL**: `<factory-url>`.
3. **Authorization callback URL**: `<factory-url>/api/auth/callback/github`.
4. Register the app. Copy the client ID, generate a client secret, and copy that too. GitHub shows the secret once.

Do not create the GitHub App here. The dashboard does that for you in step 10.

## 6. Prepare the sign-in mail

1. In Nylas, create an application and an API key. This is `NYLAS_API_KEY`.
2. Choose who sends the mail:
   - Connect a mailbox in Nylas and copy its grant ID. This is `NYLAS_GRANT_ID`.
   - Or verify a domain in Nylas and choose an address on it. This is `EMAIL_FROM`.
3. If your Nylas application is not in the US region, note its API address for `NYLAS_API_URI`.

## 7. Set the environment variables

In Vercel, open **Settings › Environment Variables**. Add each variable for the **Production** environment only. A preview deployment that had them would work on the production database.

Make the four secrets with these commands. Run each one again for each value:

| Variable | Command |
|---|---|
| `FACTORY_ENCRYPTION_KEY` | `openssl rand -base64 32` |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` |
| `CRON_SECRET` | `openssl rand -hex 32` |
| `FACTORY_OPS_SECRET` | `openssl rand -hex 32` |

> **Save `FACTORY_ENCRYPTION_KEY` in your password manager now.** It seals every credential the factory stores. If you lose it, those credentials are lost.

**Required:**

| Variable | Value |
|---|---|
| `DATABASE_URL` | The pooled address from step 2 |
| `DATABASE_URL_UNPOOLED` | The direct address from step 2 |
| `FACTORY_ENCRYPTION_KEY` | From the table above |
| `BETTER_AUTH_SECRET` | From the table above |
| `BETTER_AUTH_URL` | `<factory-url>` |
| `CRON_SECRET` | From the table above. Vercel sends it with each timer call. |
| `FACTORY_OWNER_EMAIL` | Your email address. The person who signs in with it owns the factory. |
| `NYLAS_API_KEY` | From step 6 |
| `NYLAS_GRANT_ID` or `EMAIL_FROM` | From step 6. One of the two is enough. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | From step 5 |
| `FACTORY_SANDBOX_IMAGE` | The value from step 4, without the name in front |

**Optional, but useful from the start:**

| Variable | Value |
|---|---|
| `AI_GATEWAY_API_KEY` | A Vercel AI Gateway key. An agent uses it when no login or key is saved for it. Set a budget on the key in Vercel: the factory has no spending limit of its own. |
| `FACTORY_OPS_SECRET` | From the table above. It opens `/api/ops/tasks` for the checks in step 11. Without it, the route does not exist. |

[`.env.example`](../.env.example) lists the rest, with their defaults.

Do not set `VERCEL_TOKEN` here. A deployment gets its access to sandboxes by itself.

## 8. Prove the sandbox against real Vercel

This is the first run against the real platform. It starts real sandboxes in your project from the image of step 4, so it costs a little money. It checks what the fakes cannot: that the image starts and passes its own check, that files survive a stop, that the firewall limits the network and adds a header the sandbox never sees, and that a snapshot starts another sandbox. It runs no agent; the small job in step 11 does that.

1. In Vercel, open your **Account Settings › Tokens** and create a token for the team, with a short life.
2. In your terminal, set the values for this one session. Do not write them to a file that Git tracks.

   ```sh
   export VERCEL_TOKEN=…
   export VERCEL_TEAM_ID=team_…
   export VERCEL_PROJECT_ID=prj_…
   export FACTORY_SANDBOX_IMAGE=vcr.vercel.com/…
   ```

   The project ID is in the project's **Settings › General**.
3. Run the tests. The first command proves the sandbox itself, the second that an agent cannot leave its limits:

   ```sh
   VERCEL_LIVE_TESTS=1 pnpm test packages/sandbox/src/vercel.live.test.ts
   VERCEL_LIVE_TESTS=1 pnpm test packages/driver/src/bin
   ```

4. If one fails, stop here. Fix the cause before you deploy.
5. When they pass, delete the token in Vercel.

## 9. Deploy

1. In Vercel, open **Settings › Git** and connect `<github-owner>/<github-repo>`. The production branch is `main`.
2. Push a commit to `main`, or open **Deployments** and create a deployment from `main`.
3. Follow the build log. The build makes the dashboard, then creates the tables in the database. The new version takes requests only after both succeed.

From now on, each push to `main` deploys and migrates. A preview deployment never migrates. It also has no settings, so it does not start. That is intended.

If the build is green but every page fails, open the project's **Logs**. A production server refuses to start when a sign-in setting, the owner's address or the direct database address is missing, and the log names it.

## 10. Set up the factory in the dashboard

1. Open `<factory-url>` and sign in with the address in `FACTORY_OWNER_EMAIL`. The code comes by mail and works for 5 minutes.
2. Open **Setup** and do its steps from top to bottom:
   - Connect your GitHub account.
   - Confirm that you saved the encryption key.
   - Create the GitHub App, then install it on the repositories the factory may work on. The dashboard sends you to GitHub with everything filled in, and it stores the App's keys itself.
   - Connect Claude or Codex, unless you set `AI_GATEWAY_API_KEY`.
   - Add a repository.
3. Linear and Slack are optional. Their setup pages list the steps.

## 11. Check the deployment

Do these before the first real ticket:

1. **Timer.** In Vercel, open the project's cron jobs. `/api/cron/tick` runs each minute and answers 200. An answer of 401 means `CRON_SECRET` was changed and not deployed.
2. **Health.** Open **Health** in the dashboard. No section is red. **Reconcile** shows a tick, and **Sources** shows a GitHub delivery.
3. **Live updates.** Open the board in two windows. A change in one shows in the other without a reload.
4. **One small job.** File a one-line change in a test repository that has CI. It must reach a pull request. During the turn, its agent lines must appear on the job page.
5. **Acceptance.** [acceptance.md](acceptance.md) runs whole jobs against the deployed factory, with crashes. It needs `FACTORY_OPS_SECRET`.

Also set the GitHub Actions secret `TEST_DATABASE_URL`, so that CI can run the database tests. Give it a separate Neon project or branch, never the production database.

## Change something later

- **A variable.** A deployment keeps the values it was built with. Change the value, then redeploy.
- **The agent image.** A change in `packages/sandbox/provision/` on `main` builds a new image. Set the new `FACTORY_SANDBOX_IMAGE` and redeploy. The factory builds its warm snapshots again.
- **The encryption key.** Follow [key rotation](architecture.md#rotate-the-encryption-key).

## Roll back

1. In Vercel, open the project and choose **Instant Rollback** on the production deployment, or run `vercel rollback <deployment-url>`.
2. Choose the last good deployment and confirm.

What a rollback does and does not do:

- The old code runs again with the variables it was built with, including its agent image.
- **The database does not go back.** A migration must leave the schema usable for code that is one deployment older. Do not roll back further than that without a check of the migrations in between.
- A pipeline run stays on the deployment that started it. Runs that the bad version started go on with the bad code. Stop their jobs in the dashboard if that is the problem.
- Vercel stops deploying new pushes to production. When the fix is ready, promote its deployment: `vercel promote <deployment-url>`. After that, pushes deploy again.

If the data itself is damaged, restore the database to an earlier time in Neon. That loses everything after that time.
