# Connections

The Harnesses settings page (`/settings/harnesses`) lists the harnesses a job can run on and lets the owner save an API key, paste a Claude `claude setup-token` token, or start a subscription sign-in for each provider. Saved keys are sealed and never shown again. The job form disables a harness that has no connection.

## Sub-features

- `conn-list` shows Claude Code and Codex as running on Vercel AI Gateway (`[data-gateway]` in the status line) until each has a connection. Without `AI_GATEWAY_API_KEY` they read `Not connected`. Every card that offers a subscription shows the licence notice (`[data-subscription-terms]`). Local.
- `conn-token` saves a Claude setup token, refuses an API key pasted in its place, and shows `Subscription · token ending <last 4>`. A Claude job then records `credential: subscription` on `turn.started`, `cost_usd` null on `turn.ended`. The job page shows `Subscription`, and the turn, header, board card, the `/jobs` panel and `/spend` show its tokens or `not metered`, never a dollar amount. Local.
- `conn-key` saves an API key and marks the provider connected. Local.
- `conn-form` lists a harness in the job form's `Harness and model` picker as usable when its provider is connected or the gateway key is set. Local.
- `conn-login` runs Codex's device-code sign-in (`Sign in with ChatGPT`) through the `connectLogin` task. The card's line reads `Sign in once with your <account> account in a sign-in sandbox.` (ChatGPT for Codex), followed by the provider's own note if it has one. Deployed only.

## How to get to it (user POV)

- Choose `Settings` in the sidebar, then `Harnesses`. `/connect` redirects there.

## Driving it with Playwright

Preconditions:

- Baseline from the README.

- **List.** Open `/settings/harnesses`. The Claude card (`[data-harness="claude"]`) and the Codex card have `[data-gateway]` in their status line, because `up.ts` sets a gateway key. A connected card shows `Saved <time>` and `Disconnect` in its footer.
- **Token.** In the Claude card fill `#claude-setup-token` with `sk-ant-oat01-` plus at least 20 characters and click `Save` in `form[data-credential-form="setup_token"]`. A status reads `Claude Code subscription token saved.`, and the card has `data-connected="subscription"`. A pasted `sk-ant-api…` value is refused with `That is an Anthropic API key.`
- **Save a key.** Fill the `API key` textbox in the Codex section (placeholder `Codex API key`) with a fake value, and click the `Save` button in the same form. A status reads `Codex API key saved.`, and the section reads `API key · key ending <last 4> Connected`.
- **Form.** Open `/`. The picker lists `Codex` and its models.
- **Proof.** `db.ts sql "select provider, method from connections"` lists the provider. The page source and `browser.log` never contain the key you typed.

## Gotchas

- Both cards have a textbox named `API key` and a button named `Save`. Scope each locator to its section, for example by the placeholder `Codex API key`.
- A job on a fake-key harness still runs the Claude fixture locally, because a local run always starts the recorded agent.
