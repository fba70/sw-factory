# Setup checklist

`/setup` lists the nine deploy steps in order and marks each one done or left from the factory's own state. A step left carries a button that names its action (`Connect GitHub`, `Create GitHub App`, …) and links to the page that does it; the first required step left is the next one, with `data-next`, `aria-current="step"`, an accent row and the primary button. A done step links back by its title. `nextSetupStep` in `packages/core/src/setup.ts` picks the next step, and Home can use it too. A Linear or Slack step that is saved but being checked or refused shows a `Checking` or `Failed` badge. While a required step is left, the sidebar has a `Setup` link and, above the account menu, a one-line `Setup N/M` row with a thin progress line. `setupChecklist` in `packages/core/src/setup.ts` maps the facts that `loadSetupFacts` in `packages/db/src/setup.ts` reads to the steps.

## Sub-features

- `setup-steps` shows each step as an `li` with `data-step` (`sign_in`, `github_account`, `backup_key`, `github_app`, `install_app`, `provider`, `base_snapshot`, `repo`, `first_job`) and `data-state` (`done`, `todo`). Required steps come first, then the optional ones under their own heading. The paragraph above them carries `data-setup-remaining`. Local, with seeded rows for the GitHub App, the webhook and the base snapshots.
- `setup-github-account` is the `github_account` step, the next one on a fresh run. Its `Connect GitHub` button links to `/settings/account`. Until it is done, the GitHub App step has no link and `/setup/github-app` offers `Connect your GitHub account`. Local, with GitHub's callback faked in the check's process.
- `setup-key-backup` is the `Back up the encryption key` step. Its `Back up key` button links to `/setup/encryption-key`, which names the `FACTORY_ENCRYPTION_KEY` value under Vercel's Environment Variables and never shows the key. The owner-only `I've saved it` button records one `key_backup.confirmed` event on the owner's `account:<id>` stream, and the page's badge (`[data-key-backup]`) turns from `none` to `confirmed`. Local.
- `webhook-health` is the Webhook card on `/setup/github-app` (`[data-webhook-health]`): `waiting` with a calm note (the next push or pull request delivers, and Active plus `Reset webhook` only as a fallback) until a signed GitHub delivery arrives, then `working`. It reads `github_app.first_delivery_at`, stamped on the App's first signed delivery, which outlives retention's pruning of the delivery events and which Reset webhook never clears. `no_secret` for an App without a stored secret. `Reset webhook` asks first when a secret is stored. Local, with the fake GitHub and a signed delivery posted to `/api/github/webhook`.
- `sign-in-helper` is the box on `/settings/account` (`[data-oauth-app-urls]`) with the Homepage URL and the Authorization callback URL, shown to an owner with no GitHub connection. Local ([sign-in](./auth.md)).
- `setup-row` is that sidebar row, a link named `N of M steps set up, open the checklist` (`[data-setup-card]`). `Hide setup progress`, shown on hover or focus and always on touch, hides it until the progress changes: it stores `N/M` under `factory:setup-hidden` in localStorage. The collapsed rail leaves it out. Local.
- `setup-nav` is the sidebar `Setup` link. It leaves the sidebar once no required step is left; Settings, Integrations then links the checklist. Local.

How each step decides done:

| Step | Done when |
|---|---|
| `sign_in` | Always, because the page is owner-only. |
| `github_account` | The owner has connected a GitHub account. The step links to `/settings/account`. |
| `backup_key` | A `key_backup.confirmed` event exists, which `I've saved it` on `/setup/encryption-key` writes once per factory. |
| `github_app` | A `github_app` row exists. |
| `install_app` | `Install the App on repositories`. The App's sealed secrets hold a webhook secret, which the manifest callback stores from GitHub's conversion (or `Reset webhook` stores once GitHub accepted it). The step never asks for webhook configuration. |
| `provider` | A `connections` row exists, or `ANTHROPIC_API_KEY` is set on the web service. |
| `base_snapshot` | `Wait for the base sandbox snapshot`. `newestBaseSnapshotOverview` is ready. The detail names the phase otherwise: not started, building, failed or exhausted. |
| `repo` | An enabled `repos` row exists. |
| `first_job` | A `jobs` row exists. |

## How to get to it (user POV)

- Click `Setup` or the `Setup N/M` row in the sidebar, or `Open the setup checklist` under Settings, Integrations.

## Driving it with Playwright

Preconditions:

- A fresh run. The check refuses a database that already holds a GitHub App, a job or a base snapshot row.

```sh
node --import tsx .claude/skills/verify/checks/setup.ts
node --import tsx .claude/skills/verify/checks/webhook-setup.ts   # after setup.ts, before any check that posts a GitHub delivery
node --import tsx .claude/skills/verify/checks/sign-in-helper.ts  # any time
```

The check reads every step's `data-state` at each stage and compares the whole map.

1. Fresh: the sidebar shows the `Finish setup` card, and a click opens `/setup`. `provider` and `repo` are done already, because `up.ts` sets `ANTHROPIC_API_KEY` and `FACTORY_DEMO_REPO`.
2. The next step is `github_account`, and its `Connect GitHub` link opens `/settings/account`. Once an account is connected, the step turns done and `/setup/github-app` offers `Create GitHub App`.
3. The next step is `backup_key`. `Back up key` opens `/setup/encryption-key`, `I've saved it` writes one `key_backup.confirmed` without the key, and the step turns done.
4. A seeded failed base snapshot row: `base_snapshot` stays `todo` with `The last build failed`.
5. A job filed through the home form, and a seeded ready base snapshot row: `first_job` and `base_snapshot` are done. The job stays `queued`, because no pipeline runs it.
6. A seeded GitHub App and webhook secret: every step is done, `data-setup-remaining` is 0, and the sidebar card is gone.
7. `Disconnect GitHub` on `/settings/account` turns `github_account` back to `todo`.

## Gotchas

- The GitHub App, the webhook secret and the base snapshots are seeded rows, because the local factory has no GitHub and no `buildBaseSnapshot` task. Report those states as proven from seeded rows. The App's installation itself is not stored anywhere, so the page counts the stored webhook secret as the step's proof.
- The `provider` step without `ANTHROPIC_API_KEY` is covered by `packages/core/src/setup.test.ts` only, because `up.ts` always sets the key.
