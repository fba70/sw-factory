# Workspace settings

The owner sets the factory-wide defaults on `/settings`: the default harness, the default model, the most jobs that may run at once, and the compute rate. A job whose request names no harness, such as one filed from a GitHub issue with no `agent:` or `model:` label in a repo with no default, runs on the default harness and model, and the New job form starts on them. A job past the cap waits at queued until a running one ends. Each save that changes something is one `settings.changed` fact and one row in the activity log. A member gets 404 on `/settings` and sees no Settings link.

`/settings` is the General section of one Settings area. `apps/web/src/app/(dashboard)/settings/layout.tsx` frames every section, and `SETTINGS_SECTIONS` in `apps/web/src/components/settings/sections.ts` lists them with the permission each needs: General (`/settings`), Harnesses (`/settings/harnesses`, see [Connections](./connections.md)), Members (`/settings/members`, see [Members](./members.md)), Integrations (`/settings/integrations`) and Account (`/settings/account`, open to everyone). The frame follows devl's settings-and-plans screen: a grouped rail (`Workspace`, `You`) with the signed-in login at its foot on wide screens, a row of pills under `lg`, which scrolls the current pill to the middle and fades at both edges, and a content column whose h1 and line under it come from the section's `description`. A person with one section sees no nav. Harnesses, Integrations, linked accounts and each registered repository on `/repos` are connection cards (`apps/web/src/components/kit/connection.tsx`): a mark, the name, a dot with one status line, then fields and a muted footer. Integrations lists the GitHub App, Linear and Slack with a status from the setup checklist's steps and a link to each setup page. `/connect`, `/members` and `/account` redirect to their sections (`apps/web/next.config.ts`).

## Sub-features

- `settings-save` writes the `settings` row and appends one `settings.changed` on the `settings:workspace` stream, naming only the changed settings as `from` and `to`. Local.
- `settings-unchanged` says `Nothing changed.` and appends nothing when the form matches the row. Local.
- `settings-refused` refuses a cap below 1 or above 50, a model the harness does not offer, and a switch to a harness with no credential (whose option reads `(not connected)` and is disabled), with a message, and writes nothing. The refused input gets `aria-invalid`, is described by the save bar's status and takes focus.
- `settings-stale` refuses a save from a page loaded before another tab's save (`Not saved: settings changed in another tab.`), so it cannot undo that save. The form sends the `settings:workspace` stream version it loaded as `revision`; `changeSettings` compares it under the row lock. `Reload` re-reads the page and keeps the edited fields. Covered by `apps/web/src/app/(dashboard)/settings/actions.test.ts` and `packages/db/src/settings.test.ts`.
- While a save is pending the bar reads `Saving…` and Discard is disabled. Leaving a dirty form by a link or a reload asks first. Local, after removing the input's `min` so the browser lets the value through.
- `settings-compute-rate` stores a new rate in `settings.compute_usd_per_hour`, names it in `settings.changed`, and every compute estimate (job pages and the `/jobs` panel, board cards, `/spend`) prices at it. A negative rate or one above $10 is refused. Local.
- `settings-new-job-preset` makes the New job form start on the default harness and model. Local.
- `settings-issue-default` files an issue's job on the default harness and model. Not verifiable locally: issues come from GitHub. `packages/sources/src/intake.test.ts` covers it.
- `settings-cap` holds a job at queued when the row's cap is reached. Covered by `packages/sources/src/intake.test.ts`; locally every turn replays the same recording, so a check would only restate that test.
- `settings-activity` lists `octocat@example.com changed the settings` with the changes as its detail. Local.
- `settings-owner-only` gives a member 404 on `/settings` and no sidebar link. Local, with hubot signed in through an invite.
- `settings-save-bar` is the sticky bar at the foot of the General form. It reads `Unsaved changes` with `Discard` once a field differs from the saved row, so switching a field away and back clears it, and holds the save result otherwise. Save stays enabled, so a save with nothing changed still answers. Local.

## How to get to it (user POV)

- As the owner, choose `Settings` in the sidebar. Pick a default harness and model, type the max running jobs, and choose `Save`.
- Open `Activity` to see the change.

## Driving it with Playwright

Preconditions:

- Baseline from the README: `up.ts`'s `db:migrate` creates the row as `claude`, no model, 3 jobs. The check puts that row back first (`freshSettings`), so it runs in any order. `node --import tsx .claude/skills/verify/checks/settings.ts` runs every local sub-feature in about 30 s, and puts the defaults back at the end.

- **Form.** `getByRole("form", { name: "Settings" })` holds `getByRole("combobox", { name: "Default harness" })`, `getByRole("combobox", { name: "Default model" })` (its empty value is `Harness default`), `getByRole("spinbutton", { name: "Max running jobs" })`, `getByRole("spinbutton", { name: "Compute rate (USD an hour)" })` and `getByRole("button", { name: "Save" })`.
- **Result.** The save bar holds one `status` paragraph whose text changes: `No unsaved changes`, `Unsaved changes`, then `Saved.`, `Nothing changed.` or the refusal. A refusal keeps the edits and `Discard`. Read the result as `[data-save-bar] [role=status]:not(svg)` filtered to text without `unsaved changes`; the Save button's spinner is an `svg` with role `status`.
- **Database.** `db.ts rows "select default_harness, default_model, max_running, compute_usd_per_hour from settings"` and `db.ts sql "select stream_version, payload from events where stream = 'settings:workspace'"`.

## Gotchas

- The row is primary data, not a projection. `db.ts rebuild-check` does not cover it, and a replay never changes it.
- `FACTORY_MAX_RUNNING_JOBS` is read only when `db:migrate` creates the row. Changing it on a run that has a row does nothing.
- After a refused save, React resets the form to the saved values; only the message stays.
- A message from an earlier save stays until the next one finishes. Load `/settings` again before each save you read.
