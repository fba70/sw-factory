# Members and invites

The owner invites a teammate by GitHub login on `/settings/members` and copies a link that is shown once. The teammate opens the link, signs in with GitHub as that login, and becomes a member: they file, answer, steer, take over and merge, but `/settings`, `/settings/harnesses`, `/settings/members`, `/settings/integrations`, `/setup/github-app` and `/repos` answer 404 and the sidebar shows none of those links. A member opens `/settings/account` from the account menu and sees no section nav, because Account is their only section. The owner can revoke an open invite, remove a member, make a new link for an invited login, or invite a removed login again. A row action from a tab that missed a change in another tab is refused, so a stale tab cannot revive a revoked invite. Removing a member signs them out at once and hands back every job they drive. Every invite, join, revoke and removal is a row in the activity log.

## Sub-features

- `members-invite` creates a seat and shows its link once, with a Copy button. Local.
- `members-landing` shows the invited login on `/sign-in/invite/<token>`, and says when a link is not valid or has expired. Local.
- `members-join` binds the seat to the GitHub id on the first sign-in through the link. Local, through `sign-in.ts <file> hubot <token>`, because the browser cannot follow the redirect to github.com.
- `members-member-rights` lets a member file a job, answer in the Inbox and take over, and gives 404 on the owner pages. Local.
- `members-remove` ends the member's sessions, deletes their passkeys, and hands back their jobs as the owner (`driver.changed` with `how: "force"`) in the removal's own transaction, and refuses their next sign-in with `not_invited`. Local.
- `members-revoke` and `members-new-link` stop an open link (`invite_invalid`) and replace it. Local.
- `members-activity` lists Invited, Joined, Revoked invite and Removed rows under the login, with no job link. Local.

## How to get to it (user POV)

- As the owner, choose `Settings` in the sidebar, then `Members`, type a GitHub login and choose `Invite`. Copy the link and send it.
- As the invitee, open the link and choose `Sign in with GitHub`.
- As the owner, choose `Revoke`, `Remove` or `New link` on a row.

## Driving it with Playwright

Preconditions:

- Baseline from the README. `bun .claude/skills/verify/checks/members.ts` runs every sub-feature; one turn of the fake agent runs, so it takes about a minute.

- **Invite.** On `/members`, fill `getByRole("textbox", { name: "GitHub login" })` and click `getByRole("button", { name: "Invite", exact: true })`. The link is `getByTestId("invite-link")`. Rows are `getByRole("region", { name: "People with access" }).locator('li[data-login="<login>"]')` with `data-state` `owner`, `active`, `invited` or `removed`. The region holds up to three lists: people with access, `Invites`, and `Revoked and removed`, where a removed seat stays with `Invite again`. The new link's panel always shows in the login's row, whether it came from the invite field or from the row.
- **Join.** Open the link's path as `anonymous` and read `getByTestId("invited-login")`. Then run `sign-in.ts <run>/hubot.json hubot <token>` with the run's env, and `openDashboard(check, { as: "hubot" })` drives as hubot.
- **Remove and revoke.** A member's row has an ellipsis menu: click `getByRole("button", { name: "Actions for <login>" })`, then `getByRole("menuitem", { name: "Remove" })`. A pending invite shows `Revoke` and `New link` on its row. Then click the same verb in `getByRole("alertdialog")`. `New link` asks too, since the old link stops working; the new link's panel takes the row's full width below its buttons.
- **Stale tab.** Every row action sends the seat version the row shows. `New link`, `Invite again`, `Revoke` and `Remove` from a tab that missed a change made in another tab write nothing and say `Nothing changed: <login>'s invite changed in another tab. Reload to see it.` with a `Reload` button. Covered by `packages/db/src/members.test.ts` and the action tests.
- **Database.** `db.sh sql "select login, state, github_id, version from members"`, and the facts on `stream like 'member:%'`. `db.sh rebuild-check` covers the `members` table.

## Gotchas

- The token is never stored, not even in the OAuth state (`verifications` holds its sha256), so a reload of `/settings/members` no longer shows the link. Use `New link` for another one; it replaces the old token.
- A removed member's sessions are deleted with the removal, so their next request lands on `/sign-in` (signed out), not on `/sign-in/error`. The refusal shows on their next sign-in.
- `FACTORY_OWNER_GITHUB_LOGIN` (`octocat` locally) cannot be invited. Its row on `/settings/members` comes from the setting, not from a seat.
- The hand back commits with the removal, so the job's `driver` is null as soon as the row says `removed`. `db.sh sql "select id, driver from jobs"` shows it; there is no second step to wait for.
