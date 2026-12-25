# Software Factory V2: Tech Stack

Status: living reference. Last verified against package.json files on 2026-12-07.

Companion to [prd.md](../prd.md) and [architecture.md](architecture.md). The baseline is V1's stack, with Neon, Vercel, Modal and T3 replaced by Render.

Render runs the whole factory: Sandboxes and their snapshots for the agents, Workflows for the pipeline, a Web Service for the dashboard, a Cron Job for `reconcile`, and Postgres for state. [Render platform](#render-platform) lists how the code reaches each one.

This page names version families, not pins. The `package.json` files at the root, in `apps/` and in `packages/` are the source of truth for versions. Every dependency there is pinned exactly, with no `^` or `~` range. The root `package.json` pins pnpm in its `packageManager` field. `packages/sandbox/provision/base.sh` pins the tools in the sandbox base snapshot.

## Runtime and tooling

| Choice | Use | Why |
|---|---|---|
| **TypeScript 5** (strict) | Everything | Same as V1 |
| **Node.js 24, pnpm, tsx** | Runtime, package manager and workspaces, and running TypeScript scripts | The runtime of Vercel Functions and Sandbox |
| Production runtime | Node.js 24 everywhere | One runtime for the app, the pipeline and the driver |
| **zod 4** | Every boundary: webhooks, events, ACP payloads, recipe, settings, env | Same as V1 |
| **ESLint 9** + `typescript-eslint` boundary rules in `eslint.config.js` | Keeps `packages/core` and `packages/events` pure, keeps the sandbox-side driver away from credentials, and stops `apps/web` from importing write paths | V1 had a lint-boundary regression; keep it |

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
| **Render Postgres** | All durable state |
| **Drizzle ORM** + **drizzle-kit** | Schema, migrations, queries (same as V1) |
| **pg** (node-postgres) | Driver. Pooled for web, direct for migrations |
| Postgres `LISTEN`/`NOTIFY` | Live updates. `packages/db/src/store.ts` calls `pg_notify('events', ...)`, and `apps/web/src/services.ts` holds one `LISTEN` connection per process |

No Key Value instance or Redis client is part of the stack.

## Render platform

| Choice | Use |
|---|---|
| **@renderinc/sdk** | Workflow task definitions, triggering runs, Sandboxes (create, exec, files, snapshots, network policy) |
| **Render API** (REST, plain `fetch`) | Workspace, workflow and web service lookup in `packages/sandbox/src/render.ts` and `packages/sandbox/src/workflows.ts` |
| **render.yaml** Blueprint | Postgres, web, workflow, cron, env group |

## Integrations

| Choice | Use |
|---|---|
| **GitHub App** over the REST API | `packages/github` calls `api.github.com` with `fetch`. It signs the App JWT and verifies webhook HMACs with `node:crypto`. No Octokit package is installed. Installation tokens, PRs, merges, reverts, comments, webhooks and the App manifest flow live there. The App's credentials are stored in the `github_app` table |

Planned, not installed: Linear and Slack sources. Neither has a package or a dependency yet.

## Sandbox side (the base snapshot)

`packages/sandbox/provision/base.sh` provisions the base sandbox snapshot on Render's default image. Its pins live in that script, not in a `package.json`.

| Choice | Use |
|---|---|
| Base snapshot | Built by `base.sh` and captured as a Render snapshot inside the sandbox group (`packages/sandbox/src/base-snapshot.ts`). Render doesn't build Dockerfiles |
| **@agentclientprotocol/sdk** (ACP TypeScript SDK) | Installed in the snapshot for the harness adapters |
| **Claude Code** via `@agentclientprotocol/claude-agent-acp` | Harness (the adapter bundles the Claude Agent SDK) |
| **Codex** via `@agentclientprotocol/codex-acp` | Harness |
| **Cursor CLI** (`agent --force --approve-mcps acp`) | Harness, from a checksummed tarball |
| **Grok Build** (`grok agent --always-approve stdio`) | Harness, from `@xai-official/grok` |
| **chrome-headless-shell** (Chrome for Testing) and **agent-browser** | The agents' headless browser, driven from the shell. The shell comes from a checksummed zip, `agent-browser` from npm ([spike 06](archive/spikes/06-agent-browser.md)) |
| **pstack** (`michael-denyer/pstack-claude`, MIT) and the factory skill | The agents' skills: `poteto-mode`, its workflow skills and its principles, fetched from GitHub by pinned commit with their licence files, plus the factory's own rules skill, which ships in the driver bundle and the driver writes each turn. Claude loads them as local plugins, Codex, Grok and Cursor from `~/.agents/skills` ([spike 07](archive/spikes/07-pstack-in-sandboxes.md)) |
| Driver bundles | `driver.mjs` and `report-mcp.mjs`, built by `pnpm run build:driver` and uploaded per turn. `report-mcp` is the `factory-report` MCP server, written against the protocol directly with no MCP SDK |
| git, no `gh` | The agent has no `gh` and no GitHub write token. PR actions go through `factory-report` tools |

`packages/driver/src/bin/harness.ts` holds the command and credentials for each harness.

## Testing

| Choice | Use |
|---|---|
| `pnpm test` | Unit and integration tests across `apps/`, `packages/` and `tests/`, on Node's built-in runner |
| Throwaway Postgres | `packages/testing/src/postgres.ts` makes one database per suite on Neon. Only `SKIP_DB_TESTS=1` skips those tests |
| Fakes in `packages/testing` | GitHub (`github.ts`, `git-http.ts`), Sandbox (`sandbox.ts`, `local-sandbox.ts`) and an ACP agent (`fake-acp.ts`), so the pipeline runs with no network. There are no Linear or Slack fakes |
| Repo checks in `tests/` | Doc links, lint boundaries and version pins |


## Explicitly not used

- **Neon** (Postgres, Auth, Realtime, Functions), replaced by Render Postgres, Better Auth, Postgres `LISTEN`/`NOTIFY` and the Web Service.
- **Vercel**, replaced by the Render Web Service.
- **Modal**, replaced by Render Sandboxes.
- **T3 Code**: the harness abstraction is ACP, threads are ACP sessions plus sandbox disk, and the UI is the dashboard.
- **The Mac runner and launchd**, replaced by Render Workflows and the Cron Job.
