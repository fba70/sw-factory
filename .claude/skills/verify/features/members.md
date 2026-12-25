# Members and invites

The owner invites a teammate by email address on `/settings/members`. The teammate gets a mail that links `/sign-in`, signs in there with a code sent to that address, and becomes a member: they file, answer, steer, take over and merge. The owner pages answer 404 to a member, and the sidebar does not link them. The owner can revoke an open invite, remove a member, or invite an address again. Removing a member signs them out at once and hands back every job they drive. Every invite, join, revoke and removal is a row in the activity log.

## Sub-features

- `members-invite` creates a seat that stays open for seven days, and mails the invite. The row says whether the mail went. Local.
- `members-join` makes the seat active and binds it to the user on the first sign-in. Local.
- `members-invite-again` mails an open or a removed address again and gives it seven new days. It asks first. Local.
- `members-member-rights` gives a member 404 on the owner pages and their own `/settings/account`. Local. Their job, answer and takeover wait for the pipeline.
- `members-revoke` ends an open invite. Local.
- `members-remove` ends the member's sessions and mails that address no more codes. Local. The hand back of their jobs (`driver.changed` with `how: "force"`) waits for the pipeline.
- `members-activity` lists the invited, joined, revoked and removed rows, with no job link. Local.

## How to get to it (user POV)

- As the owner, choose `Settings` in the sidebar, then `Members`, type an address and choose `Invite`.
- As the invitee, open the link in the mail and sign in with a code.
- As the owner, choose `Revoke`, `Remove` or `Invite again` on a row.

## Driving it with Playwright

Preconditions:

- Baseline from the README. `node --import tsx .claude/skills/verify/checks/members.ts` runs every sub-feature. `checks/sign-in.ts` proves the same life through the sign-in pages and the mail.

- **Invite.** `inviteOnMembersPage(owner, email)` in `scripts/people.ts` fills the textbox `Email`, clicks `Invite`, and waits for `[data-invite-for="<email>"][data-mailed="true"]`. Rows are `seatRow(owner, email)`, an `li[data-email]` with `data-state` `owner`, `active`, `invited` or `removed`.
- **Join.** `joinHubot(owner)` invites hubot and signs hubot in. `openDashboard(check, { as: "hubot" })` then drives as hubot.
- **Remove and revoke.** `removeOnMembersPage(owner, email, "Remove" | "Revoke")`. `Remove` is in the row's `Actions for <email>` menu, and `Revoke` is on the row. Both ask in an `alertdialog`.
- **Stale tab.** Every row action sends the seat version the row shows, so a tab that missed a change writes nothing and offers `Reload`. Covered by `packages/db/src/members.test.ts` and the action tests.
- **Database.** `db.ts sql "select email, state, user_id, version from members"`, and the facts on `stream like 'member:%'`. `db.ts rebuild-check` covers the `members` table.

## Gotchas

- A removed member's next request lands on `/sign-in`, signed out. The sign-in page does not say they were removed: it shows the code step and sends nothing.
- The owner (`octocat@example.com` locally) cannot be invited. Its row comes from the setting, not from a seat.
