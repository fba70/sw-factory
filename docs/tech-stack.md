# Software Factory V2: Tech Stack

Status: living reference. Last verified against package.json files on 2026-12-25.

Companion to [prd.md](../prd.md) and [architecture.md](architecture.md).

Two services run the factory. **Vercel** hosts one Next.js app that holds the dashboard, the webhooks and the pipeline, and it runs the timer, the workflows and the sandboxes. **Neon** holds the Postgres database. [Vercel platform](#vercel-platform) lists how the code reaches each part.

This page names version families, not pins. The `package.json` files at the root, in `apps/` and in `packages/` are the source of truth for versions. Every dependency there is pinned exactly, with no `^` or `~` range. The root `package.json` pins pnpm in its `packageManager` field. `packages/sandbox/provision/base.sh` pins the tools in the agent image.

## Runtime and tooling

| Choice | Use | Why |
|---|---|---|
| **TypeScript 5** (strict) | Everything | Same as V1 |
| **Node.js 24, pnpm, tsx** | Runtime, package manager and workspaces, and running TypeScript scripts | One runtime for the app, the pipeline and the driver |
| **zod 4** | Every boundary: webhooks, events, ACP payloads, recipe, settings, env | Same as V1 |
| **ESLint 9** + `typescript-eslint` boundary rules in `eslint.config.js` | Keeps `packages/core` and `packages/events` pure, keeps the sandbox-side driver away from credentials, and stops dashboard code from importing write paths or the pipeline | V1 had a lint-boundary regression; keep it |

## Web (dashboard)

| Choice | Use |
|---|---|
| **Next.js 16** (App Router) | Dashboard, server actions, route handlers for webhooks and SSE |
| **React 19** | UI |
| **Tailwind CSS 4** + **coss ui** on **Base UI** (`@base-ui/react`) | Theme tokens and primitives from the coss registry, installed with the shadcn CLI. One blue accent (`--primary`, `--ring`); stage colours are `--stage-*` tokens in `globals.css` |
| **lucide-react** | Icons |
| **motion** | Board transitions |
| **next-themes** | Dark/light |
| ASCII accents | Our own glyph primitives in `apps/web/src/components/ascii/`: a static block-letter mark and box-drawing art, and a sweeping indeterminate bar. They stay monochrome and hold a still frame under reduced motion. The asciicn registry was measured and not installed: its loader and progress bar alone added 11.6 KB gzip to `/inbox` and its engine fails our strict type check |
| Diff tab | Our own review in `apps/web/src/components/job/diff.tsx` and `apps/web/src/components/job/review/`. No diff library is installed |
| Forms | No form library is installed |
| Chat/timeline UI | Built on the coss primitives. The timeline renders *factory events*, not AI SDK messages, so we own the component |
| SSE | Native `ReadableStream` route handlers, `EventSource` in the browser |

## Auth

| Choice | Use |
|---|---|
| **Better Auth** | Sessions, the `emailOTP` plugin for six-digit sign-in codes, GitHub OAuth to connect a GitHub account, Drizzle adapter (`apps/web/src/auth.ts`) |
| **Nylas Transactional Send** | Mails the sign-in codes and invites with `fetch` (`apps/web/src/email.ts`). Development prints the mail to the log when it is not configured |
| Owner | One owner per deployment. `FACTORY_OWNER_EMAIL` names the owner, and the `owner_binding` table records the user who signed in with it |

## Data

| Choice | Use |
|---|---|
| **Neon Postgres** | All durable state |
| **Drizzle ORM** + **drizzle-kit** | Schema, migrations, queries (same as V1) |
| **pg** (node-postgres) | Driver. The dashboard queries through Neon's pooled address. `LISTEN`, migrations and the pipeline use the direct address |
| Postgres `LISTEN`/`NOTIFY` | Live updates. `packages/db/src/store.ts` calls `pg_notify('events', ...)`, and `apps/web/src/services.ts` holds one `LISTEN` connection per server process |

No Redis or other cache is part of the stack.

## Vercel platform

| Choice | Use |
|---|---|
| **Vercel Functions** (Pro plan) | Every page, route and pipeline slice. One call lasts at most 800 s |
| **Workflow SDK** (`workflow`) on Vercel Workflows | Runs the pipeline. `apps/web/src/pipeline/workflow.ts` is one durable workflow that runs a task slice by slice |
| **Vercel Sandbox** (`@vercel/sandbox`) | The microVMs that agents, checks and warm builds run in: create, exec, files, snapshots, stop, network policy. `packages/sandbox` wraps it |
| **Vercel Container Registry** | Holds the agent image that sandboxes start from. `.github/workflows/agent-image.yml` pushes it |
| **Vercel Cron** | Calls `/api/cron/tick` once a minute. `apps/web/vercel.json` declares it |
| **Vercel AI Gateway** | Model access for Claude Code and Codex when no login or key is saved |

## Integrations

| Choice | Use |
|---|---|
| **GitHub App** over the REST API | `packages/github` calls `api.github.com` with `fetch`. It signs the App JWT and verifies webhook HMACs with `node:crypto`. No Octokit package is installed. Installation tokens, PRs, merges, reverts, comments, webhooks and the App manifest flow live there. The App's credentials are stored in the `github_app` table |
| **Linear** and **Slack** | Job sources. The code calls their APIs with `fetch` and verifies their webhooks itself. No SDK is installed |

## Sandbox side (the agent image)

`packages/sandbox/provision/Dockerfile` builds the image and `packages/sandbox/provision/base.sh` installs the tools in it. The pins live in those two files, not in a `package.json`. [The image's README](../packages/sandbox/provision/README.md) says how to build it.

| Choice | Use |
|---|---|
| Agent image | Node.js 24 on Debian, for `linux/amd64`. `FACTORY_SANDBOX_IMAGE` names the version that sandboxes start from |
| **@agentclientprotocol/sdk** (ACP TypeScript SDK) | Installed in the image for the harness adapters |
| **Claude Code** via `@agentclientprotocol/claude-agent-acp` | Harness (the adapter bundles the Claude Agent SDK) |
| **Codex** via `@agentclientprotocol/codex-acp` | Harness |
| **chrome-headless-shell** (Chrome for Testing) and **agent-browser** | The agents' headless browser, driven from the shell. The shell comes from a checksummed zip, `agent-browser` from npm ([spike 06](archive/spikes/06-agent-browser.md)) |
| **pstack** (`michael-denyer/pstack-claude`, MIT) and the factory skill | The agents' skills: `poteto-mode`, its workflow skills and its principles, fetched from GitHub by pinned commit with their licence files, plus the factory's own rules skill, which ships in the driver bundle and the driver writes each turn. Claude loads them as local plugins, Codex from `~/.agents/skills` ([spike 07](archive/spikes/07-pstack-in-sandboxes.md)) |
| Driver bundles | `driver.mjs` and `report-mcp.mjs`, built by `pnpm run build:driver` and uploaded per turn. `report-mcp` is the `factory-report` MCP server, written against the protocol directly with no MCP SDK |
| git, no `gh` | The agent has no `gh` and no GitHub write token. PR actions go through `factory-report` tools |

`packages/driver/src/bin/harness.ts` holds the command and credentials for each harness.

## Testing

| Choice | Use |
|---|---|
| `pnpm test` | Unit and integration tests across `apps/`, `packages/` and `tests/`, on Node's built-in runner |
| Throwaway Postgres | `packages/testing/src/postgres.ts` makes one database per suite on Neon. Only `SKIP_DB_TESTS=1` skips those tests |
| Fakes in `packages/testing` | GitHub (`github.ts`, `git-http.ts`), Sandbox (`sandbox.ts`, `local-sandbox.ts`), Linear (`linear.ts`), Slack (`slack.ts`) and an ACP agent (`fake-acp.ts`), so the pipeline runs with no network |
| Repo checks in `tests/` | Doc links, lint boundaries and version pins |


## Explicitly not used

- **A second app for the pipeline.** It runs in the dashboard's Vercel project. Lint keeps dashboard code away from it.
- **A model proxy of our own.** AI Gateway carries the calls that have no saved credential, and the sandbox firewall adds its key.
- **Docker, Redis or Postgres on a developer's machine.** Tests use Neon, and GitHub builds the agent image.
- **Cursor and Grok.** The harness interface can take another agent, but only Claude Code and Codex are offered.
- **T3 Code.** The harness abstraction is ACP, threads are ACP sessions plus sandbox disk, and the UI is the dashboard.
