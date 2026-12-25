# Sign-in and the owner gate

The owner named at deploy (`FACTORY_OWNER_EMAIL`) and the members the owner invited can use the dashboard. A person types an email address on `/sign-in`, gets a six-digit code by mail, and enters it on the same page. There is no password, no passkey and no GitHub sign-in: GitHub is a connection on `/settings/account`. A signed-out visitor is sent to `/sign-in` from every page, and every API and live stream answers 401.

`admit()` in `apps/web/src/auth.ts` decides who gets in. It runs in the proxy, the live streams and the lens route. Pages and server actions call `requirePrincipal()` or `requireCan(action)` from `apps/web/src/principal.ts`.

## Sub-features

- `auth-redirect` sends every dashboard page to `/sign-in?next=<path>` when signed out, and sign-in returns to that path. Local.
- `auth-401` answers 401 on `/api/board/stream`, `/api/activity/stream`, `/api/jobs/<id>/stream` and `/api/jobs/<id>/lens/<kind>` when signed out. Local.
- `auth-public` leaves `/api/health`, `/api/github/webhook` and the app icons public. Local.
- `auth-code` mails a code that works once, for five minutes. A wrong code shows an error and stays on the page. Local, with the fake mail service.
- `auth-have-a-code` opens the code step without a new mail, for a code that another browser asked for. Local.
- `auth-same-answer` shows an address with no access the same code step and the same errors, sends no mail and leaves no user. Local.
- `auth-bind` binds the owner on the first sign-in. Local (`up.ts` does it, and `doctor.ts` checks the binding).
- `auth-limits` stops a person or a client that asks for or tries too many codes. Covered by `apps/web/src/auth.test.ts`.
- `auth-signout` ends the session with `Sign out`. Local.
- `auth-owner-nav` shows `Repositories` and `Settings` in the sidebar only to a role that may `change_settings`. Inside Settings, a member sees only `Account`. Local.
- `auth-github` connects, shows and disconnects a GitHub account on `/settings/account`. To an owner with no connection it also shows the two addresses for the OAuth app (`[data-oauth-app-urls]`). Local, but GitHub's callback runs in the check's process.

## How to get to it (user POV)

- Open any page while signed out.
- Open the account menu (the address at the bottom of the sidebar) and choose `Sign out`.
- Open the account menu, choose `Account`, then `Connect GitHub`.

## Driving it with Playwright

Preconditions:

- Baseline from the README.

```sh
node --import tsx .claude/skills/verify/checks/auth-gate.ts       # redirects, 401s, public paths
node --import tsx .claude/skills/verify/checks/sign-in.ts         # both steps, the mail, a wrong and a used code, no access, dark, 390 px, a member's life
node --import tsx .claude/skills/verify/checks/sign-in-helper.ts  # the GitHub connection and the OAuth app addresses
```

- **Email step.** The form is `getByRole("form", { name: "Sign in" })`: the textbox `Email`, and the buttons `Email me a code` and `I have a code`, which is disabled while the field is empty.
- **Code step.** The form is `getByRole("form", { name: "Enter your code" })`: the textbox `Code`, the button `Sign in`, a `status` that names the address, an `alert` after a refused code, and `Use another email or ask for a new code`.
- **Mail.** `mailsTo(email)` and `mailAfter(email, seen)` in `scripts/people.ts` read what the dashboard sent. `codeIn(mail)` is the code.
- **Another check.** `signInAs(email, name)` signs a person in without the pages and saves `<run>/<name>.json`. Use it when sign-in is not the subject.

## Gotchas

- An address may ask for 5 codes in 15 minutes, and a client for 20. Call `freshLimits()` first when a check signs in through the pages.
- A code dies after three wrong tries.
- The dashboard's own process would call the real github.com, so the browser never follows `Connect GitHub` past the authorize address. `connectGitHubAs` finishes the connection in the check's process.
- Sign-out deletes the session row. Run `node --import tsx .claude/skills/verify/scripts/people.ts owner` before you drive as the owner again.
