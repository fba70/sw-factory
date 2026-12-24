# Spike 07: pstack and a factory skill in the sandboxes

Date: 2026-12-16. Machine: an Apple-silicon laptop running Docker Desktop. Every container ran as `linux/amd64` under Rosetta emulation, from an image built by running the real `packages/sandbox/provision/base.sh install` on `node:24.22.1-bookworm-slim`. No Render resources and no real API keys were used (see "What could not be measured").

**Question.** The owner decided early that V2 agents run with pstack and playbooks (spike 01, R3, and the harness table in `docs/architecture.md`). None of it was built. The agents' only instructions are `PREAMBLE` and the openers in `packages/core/src/prompts.ts`. Where does pstack come from and how is it pinned? How does each of the four harnesses, at the versions `base.sh` pins, find skills? What does that cost on every turn? What would a `factory` skill that carries `PREAMBLE`'s rules look like?

**Answer.** Install pstack 0.9.188 from GitHub by commit sha into the base image, and ship a 3 KB `factory` skill next to it. Codex, Grok and (from its source) Cursor discover skills in `~/.agents/skills` with no driver change. Claude needs one driver change: pass pstack and the factory skill as local plugins in `session/new`'s `_meta`, with a skill filter. Without the filter, Claude lists all 69 pstack skills by name only, because its skill listing is capped near 8 100 characters. Ship a subset: 14 workflow skills, the 24 principles poteto-mode links to, and `factory`. `PREAMBLE` shrinks from 939 to 343 characters, which raises `TASK_MAX` from 15 010 to 15 606. poteto-mode needs no Codex-sized variant: Codex 0.172.0 injected all 18 925 bytes of it.

| Q | Question | Verdict |
|---|---|---|
| 1 | Source and pinning | **MEASURED.** `michael-denyer/pstack-claude`, MIT, tag `v0.9.188` = `843f044e`. A `git fetch --depth 1` by sha took 3.3 s and the tree is 13.5 MB on disk (7.9 MB for the plugin alone). Not on npm. |
| 2 | How each harness loads skills | **MEASURED** for Claude, Codex and Grok in amd64 containers, offline. **READ FROM SOURCE ONLY** for Cursor, whose `session/new` needs Cursor's server. |
| 3 | Token cost per turn | **MEASURED** as characters in the real first model request (Claude, Codex, Grok) by pointing each harness at a local capture server. Tokens are estimated at 4 characters per token. Cursor: **NOT MEASURED**. |
| 4 | A `factory` skill | **DRAFTED** (Appendix A, 3 180 bytes) and proven to be listed by Claude, Codex and Grok. `PREAMBLE` and `TASK_MAX` effects computed with the repo's own `turnPrompt`. |
| 5 | Showing loaded skills | **READ FROM SOURCE.** The driver already logs every tool call. A follow-up idea only. |

---

## Setup

**Image.** `p7-base` ran `base.sh install` unchanged on `node:24.22.1-bookworm-slim` (amd64), plus `ca-certificates` so apt could use HTTPS. `base.sh verify` failed in `docker build` at the `agent-browser open` probe, which needs a runtime `/dev/shm`. That is not related to this spike, and every harness in it was checked with its own version command. `p7-pstack` added pstack at `/opt/factory/pstack`, root-owned and read-only to `runner`.

**How the prompt was observed without a model.** A 30-line Node server on `127.0.0.1:8787` wrote each request body to a file and answered 400. Each harness was started the way the driver starts it (`packages/driver/src/bin/harness.ts`), as `runner`, with `--network none`, and pointed at that server:

- Claude: `claude-agent-acp` over ACP, with `ANTHROPIC_BASE_URL` and a dummy key. The capture is the `/v1/messages` body.
- Codex: `codex debug prompt-input` (prints the model-visible input as JSON), and `codex-acp` over ACP with a `model_providers.cap` entry in `config.toml`. The capture is the `/v1/responses` body.
- Grok: `grok agent --always-approve stdio` over ACP with `GROK_XAI_API_BASE_URL`. The server also faked `GET /v1/models` and `GET /v1/api-key`, which Grok checks before `session/new`. The capture is the `/v1/chat/completions` body.
- Cursor: `agent --force --approve-mcps acp` with `CURSOR_API_ENDPOINT`. It stopped at `session/new` with "Failed to initialize session services" after `/auth/exchange_user_api_key`. Its protocol is Cursor's own RPC, so faking it was out of scope.

A minimal ACP client sent `initialize`, `session/new` (with an optional `_meta`) and one `session/prompt` ("Say ok."), the same three calls the driver makes. The scripts were throwaway files in a local scratch directory, as in the earlier spikes, and are not in the repo.

## Q1: Source, licence and pinning

| | |
|---|---|
| Upstream | [github.com/michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude). It is the Claude Code, Codex, Pi and Copilot port of Lauren Tan's pstack in [cursor/plugins](https://github.com/cursor/plugins/tree/main/pstack). The owner's machine runs it from the `pstack-claude` marketplace (0.9.74). |
| Licence | MIT, © 2026 Lauren Tan and © 2026 Michael Denyer. Four skills come from Cursor's `cursor-team-kit`, also MIT (`LICENSE-cursor-team-kit`). `NOTICE-skills.md` is the notice for a skills-only install. Ship `LICENSE`, `LICENSE-cursor-team-kit` and `NOTICE-skills.md` with the skills. |
| Versions | Git tags `vX.Y.Z` with a GitHub release each. The newest is `v0.9.188` (2026-12-14), commit `843f044e93e711ab78a4dbbf617570ca0873f676`. Releases ran from `v0.9.80` on 2026-10-09 to `v0.9.188` on 2026-12-14: 108 versions in 66 days. Pin a sha and bump it on purpose. |
| npm | Not published. The npm name `pstack` (0.1.5) belongs to an unrelated project. |
| Layout | One skills tree, `plugins/pstack/skills/`, with 69 skills, shared by every runtime. `plugins/pstack/.claude-plugin/plugin.json` makes the directory a Claude Code plugin (skills, 12 agents, a SessionStart hook). `.codex-plugin/plugin.json` does the same for Codex. |

**Reproducible install.** `github.com` and `codeload.github.com` are already in `BUILDER_EGRESS` (`packages/sandbox/src/base-snapshot.ts`). Fetching by commit is content-addressed, so it needs no separate checksum:

```sh
git init -q /opt/factory/pstack
git -C /opt/factory/pstack fetch -q --depth 1 https://github.com/michael-denyer/pstack-claude.git "$PSTACK_SHA"
git -C /opt/factory/pstack checkout -q FETCH_HEAD
rm -rf /opt/factory/pstack/.git
```

This took 3.3 s in the emulated container and gave `VERSION` 0.9.188. The codeload tarball of the same commit is 4.46 MB with sha256 `7976e7954f87ae228686075331722c023d4c9ed2ae54e60ebf14b08ca5e24361`. GitHub does not promise that archive checksums stay stable, so the git fetch is the safer pin.

**Size on disk** (`du -sk` in the container):

| Path | Size |
|---|---|
| Whole checkout, `.git` removed | 13 468 KB |
| `plugins/pstack` (the plugin: skills, agents, hooks) | 7 916 KB |
| `plugins/pstack/skills` | 7 076 KB (5 143 KB apparent) |
| `skills/poteto-mode` (SKILL.md, playbooks, references, scripts) | 1 168 KB |

Keeping only `plugins/pstack` and the three licence files cuts the base snapshot growth to about 8 MB, against the 369 MB the browser added in spike 06.

## Q2: How each harness loads skills

Versions are the ones `base.sh` pins: `claude-agent-acp` 0.110.1 (bundling `@anthropic-ai/claude-agent-sdk` 0.3.330), `codex-acp` 2.12.1 with `@openai/codex` 0.172.0, Cursor agent `2026.11.22-e9042b2`, and Grok 1.0.92.

| | Claude Code | Codex | Grok | Cursor |
|---|---|---|---|---|
| Where it looks | `~/.claude/skills`, project `.claude/skills`, and plugins. `claude-agent-acp` sets `settingSources: ["user", "project", "local"]` and spreads `_meta.claudeCode.options` into the SDK options, so `plugins: [{ type: "local", path }]` and `skills: [...]` pass through. | `$CODEX_HOME/skills` (deprecated), `~/.agents/skills`, `/etc/codex/skills` (admin scope), repo `.codex/skills` and `.agents/skills`, and installed plugins (`ext/skills/src/host_roots.rs`). | `~/.grok/skills`, `~/.claude/skills`, `~/.cursor/skills`, `~/.agents/skills`, and project `.grok/skills`. | `.cursor/skills` and `.agents/skills` (first-party), `.claude`, `.codex` and `.grok` `/skills` (third-party, behind a setting), each in home and project. A `--plugin-dir` flag loads a local plugin. |
| Proven here | Listed through `_meta` plugins, and through `~/.claude/skills` symlinks. | Listed from `~/.agents/skills` and from `/etc/codex/skills`, with or without `/etc/codex/config.toml`. Also as a plugin installed from a local marketplace path, offline. | `grok inspect` listed the skills from all four home roots. The captured request listed them too. | Nothing. Read from the bundle's `GG` root table only. |
| How the model learns of a skill | A `<system-reminder>` lists "name: description" in the first user message. The `Skill` tool loads one. The pstack plugin's SessionStart hook also injects 1 054 characters telling the agent when to invoke `pstack:poteto-mode`. | A `<skills_instructions>` developer message lists name, description and a short path. The model opens the `SKILL.md` with its shell. A `$name` in the prompt injects the whole body. `codex-acp` advertises every skill as a `$name` command. | A `<system-reminder>` lists name, description and absolute path. There is no skill tool, so the model reads the file. | Unknown. |
| Automatic or named | Automatic | Automatic | Automatic | Unknown |
| Limits measured or read | The listing stopped near 8 100 characters in every run (8 074 to 8 252). Past that, entries keep only their names. | The catalog budget is 2 % of the model's context window in tokens, or 8 000 characters when the window is unknown, and each description is cut at 1 024 characters (`render.rs`). The 69 pstack skills fit with descriptions. The 24 principle skills carry `allow_implicit_invocation: false` in `agents/openai.yaml`, so Codex hides them from the catalog. They stay readable by path. | None hit. All 69 were listed with descriptions. | Unknown |
| Change needed | Driver: `_meta` on `session/new` and `session/load`. Base image: the plugin directories. | Base image only. `$CODEX_HOME` is the per-turn credential directory that `writeCredentials` empties, so the skills must not live there. | Base image only. `~/.grok` is in `AGENT_HOME_STATE` and is deleted at snapshot time, so use `~/.agents/skills`. | Base image only, if the source is right. |

### Claude: the listing cap decides the wiring

The same first request, captured with each layout. "Reminders" is every `<system-reminder>` block in the first user message, without the prompt. "Tools" is the JSON of the tool schemas.

| Layout | Listing chars | Entries, with description | Reminders | Tools |
|---|---|---|---|---|
| Today: no skills | 6 312 | 13 built-ins, 13 | 10 352 | 47 080 |
| `_meta` plugin, all 69 pstack | 8 234 | 82, **11** | 14 588 | 47 080 |
| `_meta` plugins pstack + factory, `skills` filter of 39 | 8 074 | 39, 36 | 14 428 | 64 129 |
| Same, plus `disallowedTools: ["Workflow"]` | 8 074 | 39, 36 | 14 428 | 41 407 |
| `_meta` plugin factory only, filter `factory:factory` + `workflow-authoring` | 652 | 2, 2 | 4 692 | 47 080 |
| `~/.claude/skills`, all 69 + factory | 8 086 | 82, 13 | 12 126 | 47 080 |
| `~/.claude/skills`, the 39 | 8 087 | 51, 16 | 12 127 | 47 080 |

What the numbers show:

- **With all 69 pstack skills, the model sees only their names.** The 11 entries that kept a description were Claude Code's own built-ins (`dataviz`, `loop`, `claude-api` and others). `pstack:poteto-mode` still gets used, because the SessionStart hook names it, but the model cannot tell when `pstack:how` or `pstack:tdd` applies.
- **The `skills` filter fixes that, and only `_meta` can set it.** It hides every unlisted skill, built-ins included, so 36 of the 39 chosen skills keep their descriptions. Symlinks in `~/.claude/skills` cannot set a filter, so the built-ins crowd the cap and only 16 entries get descriptions.
- **Filtering out the built-in `workflow-authoring` skill grows the `Workflow` tool by 17 049 characters.** The tool's description inlines the reference that the skill would otherwise hold. Either keep `workflow-authoring` in the filter or disallow `Workflow`. A factory turn has no use for scripted multi-agent workflows, and disallowing it saved 5 673 characters against today.
- **The pstack plugin also adds its 12 agents** (`pstack:poteto-agent`, the effort agents, `comment-sicko`) to the Agent tool's listing: 1 880 to 3 140 characters. poteto-mode tells the agent to spawn `pstack:poteto-agent`, so they earn their place.

### Codex: no 8 000-byte truncation at 0.172.0

The claim to check was that poteto-mode's `SKILL.md` exceeds a Codex 8 000-byte skill prompt limit. At 0.172.0 (`codex-rs/ext/skills/src/render.rs`):

- `MAX_SKILL_PROMPT_BYTES = 8_000` exists. `truncate_main_prompt_contents` applies it to a skill body that is injected into the prompt. In the host path (`host_prompt.rs`) it applies only when `is_agent_plugin_skill` is true.
- `DEFAULT_SKILL_METADATA_CHAR_BUDGET = 8_000` is the catalog budget when the model's context window is unknown.

poteto-mode's `SKILL.md` at 0.9.188 is 18 925 bytes. It was injected whole in both layouts that were tried. `$pstack:poteto-mode Say ok.` sent through `codex-acp` put a 19 050-byte `<skill>` block (the body plus its wrapper) in the `/v1/responses` request:

- once with the skill linked into `/etc/codex/skills`;
- once with pstack installed as a Codex plugin (`codex plugin marketplace add /opt/factory/pstack`, then `codex plugin add pstack@pstack-claude`), 19 068 bytes.

Neither emitted the "exceeded the main prompt context limit" warning. In the usual path the model opens the file with its shell, and no cap applies to that at all. So poteto-mode needs no Codex-sized variant at these versions. The cap is in the source, though, so re-run this check when `CODEX_ACP_VERSION` or the codex it pulls changes.

Note that `codex-acp` names a skill by its plugin namespace whenever a plugin manifest sits above the skill directory, symlinks included. pstack's skills become `pstack:poteto-mode`, and `$poteto-mode` matched nothing.

## Q3: What it costs on every turn

The cost is the skill catalog, which every request in a session repeats, plus anything a hook adds. Bodies cost only when the agent opens one. Characters below are measured from the captured requests. Tokens are an estimate at 4 characters per token.

| Harness | Today | factory only | factory + subset (39) | All 69 + factory |
|---|---|---|---|---|
| Claude, reminders + tools | 57 432 | 51 772 (**−5 660**, about −1 400 tokens) | 55 835 with `Workflow` disallowed (**−1 597**, about −400 tokens) | 61 668 (+4 236, about +1 060 tokens), descriptions lost |
| Codex, `<skills_instructions>` | 2 136 | 2 501 (+365, about +90 tokens) | 5 695 (+3 559, about +890 tokens). The principles are hidden. | 14 671 (+12 535, about +3 130 tokens) |
| Grok, skills reminder | 504 | 902 (+398, about +100 tokens) | 11 673 (+11 169, about +2 790 tokens) | 21 425 (+20 921, about +5 230 tokens) |
| Cursor | not measured | | | |

Two findings matter for the choice:

- **On Claude, the recommended wiring costs less than today.** The `skills` filter drops Claude Code's own built-in skill descriptions, about 6 000 characters, which a factory turn never needs. Those savings pay for the pstack subset, its hook and its agents.
- **On Grok, the principles cost most.** Grok lists all 24 principle skills with descriptions and paths, 7 385 of the subset's 11 673 characters, where Codex hides them. If Grok's cost matters more than poteto-mode's links to the principles resolving by name, the Grok profile could point at a second tree without them. This spike does not recommend that yet.

Per-skill token counts from the harness itself were not taken. Claude Code's `/context` breakdown has a per-skill row (`skills[].tokens` in the SDK types), but `claude-agent-acp` does not expose it over ACP.

## Q4: A `factory` skill, and what `PREAMBLE` shrinks to

Appendix A is the draft. It carries every standing rule now in `PREAMBLE`, plus the ones the task named:

- report `report_stage` at every stage change;
- when blocked, report `waiting` with one question and 2 or 3 options, then end the turn;
- prove the change works before `request_pr`;
- check pages with `agent-browser` and attach screenshots;
- route multi-file, design and unknown-cause work through poteto-mode;
- never edit `.github/**` or `.factory/setup.json` (the `TRUSTED` globs in `packages/core/src/merge-decision.ts`).

It is 3 180 bytes, well under any Codex cap. Claude listed it as `factory:factory`, Codex as `factory` (or `factory:factory` when a plugin manifest sits above it), and Grok as `factory`.

**Do not rely on discovery alone for the factory's own rules.** Each harness decides by itself whether to open a skill, and Cursor's discovery is unproven. The preamble names the file's absolute path instead, which works the same on all four harnesses:

```ts
const PREAMBLE = [
  "You are working for the software factory in this checkout. Work autonomously: nobody reads this thread, so never ask here.",
  "Before anything else, read /opt/factory/skills/factory/SKILL.md and follow it. It holds the factory's standing rules.",
  "The factory's tools are report_stage and request_pr (load them with ToolSearch if you don't see them).",
].join("\n");
```

The ToolSearch line stays because Claude needs it before it can call the tools at all.

**Correction from the follow-up PR.** A local plugin keeps its skills under `skills/`, so the factory skill's path is `/opt/factory/skills/skills/factory/SKILL.md`, as Appendix A says, not the path in the block above. With the right path `PREAMBLE` is 350 characters, the longest wrapper 401, and `TASK_MAX` 15 599. The figures in the table below are for the path as drafted. Computed with the repo's `turnPrompt` and `TASK_MAX` (`packages/events/src/factory.ts`):

| | Today | With the short preamble |
|---|---|---|
| `PREAMBLE` | 939 characters, 6 lines | 343 characters, 3 lines |
| Longest wrapper, `turnPrompt("conflict", "")` | 990 | 394 |
| `TASK_MAX` = `TEXT_MAX` (16 000) − longest wrapper | 15 010 | **15 606** |
| `PROMPT_MAX` | 15 000 | 15 000, still ≤ `TASK_MAX` |

`registry.test.ts` pins `TASK_MAX` at 15 010 and must move to 15 606. `PROMPT_MAX` can stay, or rise to the new `TASK_MAX` if longer tasks are wanted.

The text that leaves the prompt does not vanish. The agent reads the skill once per session through a tool call, about 800 tokens by the estimate, and only the catalog line repeats.

## Q5: Showing which skills a turn loaded (follow-up idea)

What the driver already has:

- **Every tool call becomes a `tool.started` event** with its title, kind and an input preview (`packages/driver/src/bin/core.ts`, `tool()`). For Claude a skill load is a tool call whose `_meta.claudeCode.toolName` is `Skill` and whose `rawInput.skill` is the name (`claude-agent-acp` `tool-calls/renderer.js`). For Codex, Grok and Cursor it is a shell or read call whose input names a path ending in `/SKILL.md`.
- **The skills on offer arrive as `available_commands_update`.** Claude sends one with every skill as a command (86 to 90 entries here). `codex-acp` sends `$factory`, `$pstack:poteto-mode` and the rest. The driver drops this update today (`UNSHOWN_UPDATE_KINDS`).

So a dashboard could show a "Skills" line on each turn with no new driver plumbing: derive "loaded" from `tool.started` events that match `Skill` or `…/skills/<name>/SKILL.md`. A second step could record the offered set once per session as a new turn fact, through the `add-event-type` skill. Its value is to show when a harness did *not* see the factory skill. Neither step is needed to ship pstack.

## What could not be measured

- **Cursor, entirely.** `session/new` needs Cursor's backend, and no Cursor key was used. Its skill roots come from reading the bundled JavaScript (`GG` in the agent bundle). Whether `~/.agents/skills` is listed, what it costs, and whether the third-party roots are on by default are all unproven.
- **A real model turn on any harness.** No turn chose to open a skill, called `report_stage` after reading the factory skill, or ran a poteto-mode playbook. The captures prove what the model is *shown*, not what it *does*.
- **Exact token counts.** The table counts characters. The 4-characters-per-token figure is an estimate.
- **Why Claude's listing stops near 8 100 characters.** The cap was observed in the six runs that reached it. The rule behind it was not read.
- **Whether pstack's Claude-specific advice fits the factory.** poteto-mode's Subagents section names Claude models (`opus`, `sonnet`) and pstack's model sheet. Whether the factory's model proxy accepts those models for subagents was not checked.
- **Anything on Render**: snapshot size, build time and restore time with the extra 8 MB. Spike 06 found restore bounded by round-trip time, not size.

## Recommendation

**Install method.** In `base.sh`, fetch `michael-denyer/pstack-claude` at a pinned commit (`PSTACK_VERSION=0.9.188`, `PSTACK_SHA=843f044e93e711ab78a4dbbf617570ca0873f676`) with `git fetch --depth 1`. Keep `plugins/pstack` and the three licence files under `/opt/factory/pstack`, root-owned. Write the `factory` skill and a one-line Claude plugin manifest from a heredoc in `base.sh` to `/opt/factory/skills/factory`, so the snapshot hash covers its text.

**Per-harness wiring.**

- **Codex, Grok and Cursor:** `base.sh` creates `/home/runner/.agents/skills/<name>` symlinks, root-owned, for the subset and `factory`. That root is the one all three share. Codex and Grok were proven against it. No driver change.
- **Claude:** the driver passes `_meta.claudeCode.options` on `session/new` and `session/load`:
  - `plugins`: `/opt/factory/pstack/plugins/pstack` and `/opt/factory/skills` (the factory plugin);
  - `skills`: the subset, plugin-qualified (`pstack:how`, `factory:factory`);
  - `disallowedTools: ["Workflow"]`.
- **Everyone:** the preamble names `/opt/factory/skills/factory/SKILL.md`, so the rules hold even where discovery fails.

**Which skills.** Ship a subset of 38 pstack skills plus `factory`, not all 69:

- `poteto-mode` and the workflow skills it routes to for a single unattended turn: `how`, `why`, `tdd`, `architect`, `figure-it-out`, `fix-ci`, `fix-merge-conflicts`, `unslop`, `deslop`, `no-comments`, `technical-writing`, `typescript-best-practices`, `show-me-your-work`;
- all 24 `principle-*` skills, because poteto-mode links to them by name.

Leave out the rest:

- skills that talk to a human or to the owner's machine: `setup-pstack`, `automate-me`, `poteto-help`, `recall`, `reflect`, `what-did-i-get-done`, `teach`, `bro`;
- skills that duplicate what the factory itself does: `babysit`, `get-pr-comments`, `make-pr-easy-to-review`;
- skills that fan out to many models or long programs: `arena`, `swarm`, `interrogate`, `thermos`, the `thermo-nuclear-*` reviews, `ketchup`, `ketchup-video`;
- everything else, which can come in one by one when a turn shows the need.

The filter is the reason to cut. With all 69, Claude loses every description.

**No Codex-sized poteto-mode.** Codex 0.172.0 injected all 18 925 bytes. Re-check on every Codex bump, with the capture method above.

## Follow-up PR: implementation steps

1. **`packages/sandbox/provision/base.sh`**
   - Pin `PSTACK_VERSION=0.9.188` and `PSTACK_SHA=843f044e93e711ab78a4dbbf617570ca0873f676`.
   - In `install`, fetch by sha into a staging directory and move `plugins/pstack`, `LICENSE`, `LICENSE-cursor-team-kit` and `NOTICE-skills.md` to `/opt/factory/pstack`.
   - Write `/opt/factory/skills/.claude-plugin/plugin.json` and `/opt/factory/skills/skills/factory/SKILL.md` (Appendix A) from heredocs.
   - Create `/home/runner/.agents/skills` as root, mode 0755, with one symlink per name in a `FACTORY_SKILLS` list.
   - In `verify`:
     - check `VERSION` against `PSTACK_VERSION`;
     - check that `as_runner grok inspect --json` lists `factory`;
     - check that `as_runner env CODEX_HOME=<probe> codex debug prompt-input ok` lists `factory`;
     - extend `verify_containment` to `/opt/factory/pstack` and `/home/runner/.agents`.
   - Both probes ran offline in this spike. Add `pstack` to the printed JSON.
2. **`packages/sandbox/src/base-snapshot.ts`**: add `pstack` to `ToolVersions`. `github.com` is already in `BUILDER_EGRESS`.
3. **`packages/driver/src/bin/harness.ts` and `core.ts`**: give `HarnessProfile` a `sessionMeta` (only Claude sets it) and pass it as `_meta` in `newSession` and in `session/load`. Keep the skill list in one constant and test that it matches `FACTORY_SKILLS` in `base.sh`, the way `tests/version-pins.test.ts` reads files. Cover the `_meta` in `core.test.ts`.
4. **`packages/core/src/prompts.ts`**: the short `PREAMBLE`. Update `prompts.test.ts`, the `TASK_MAX` pin in `packages/events/src/registry.test.ts` (15 010 to 15 606), and `packages/core/src/turns.test.ts`.
5. **`packages/driver/src/report-mcp/main.ts`**: no change. The `report_stage` description already says "waiting needs a question with 2 or 3 options", which backs up the skill.
6. **`docs/architecture.md`**: replace "pstack via `_meta.claudeCode.options.plugins` or `~/.claude` in the image" in the harness table with the wiring above, and describe `/opt/factory/pstack`, `/opt/factory/skills` and `~/.agents/skills` in the sandbox section.
7. **Before merge, one real turn per harness** on a small repo, with a throwaway key: confirm the agent reads the factory skill, reports stages, and on a multi-file task opens poteto-mode. For Cursor, also confirm that `~/.agents/skills` is discovered. Compare `usage_update` input tokens with and without the change.
8. **Later, separate PR (Q5):** a "Skills" line on the turn view, derived from `tool.started`. Optionally record `available_commands_update` as a turn fact.

## Cleanup

Every container was named `p7-*` and run with `--rm`. The images `p7-base` and `p7-pstack` were removed at the end. No Render sandbox or snapshot was created, and no real API key was read or used.

## Appendix A: draft `factory` skill

Path in the image: `/opt/factory/skills/skills/factory/SKILL.md`. This is a draft for the follow-up PR, not a product file.

```markdown
---
name: factory
description: The software factory's standing rules for this turn. Stage reports, what to do when blocked, proof before request_pr, page checks with agent-browser and screenshots, when to use poteto-mode, and the files you must never edit. Read it before you start work in a factory checkout.
---

# Working for the software factory

You run unattended in a sandbox. Nobody reads this thread. The owner sees only what you send through the factory's two tools, `report_stage` and `request_pr`, and the pull request you leave behind. If you do not see those tools, load them with ToolSearch.

## Report every stage

Call `report_stage` each time your stage changes, before you start the new stage's work:

1. `investigating`: reading the code and the task, reproducing the bug.
2. `implementing`: changing code.
3. `verifying`: running the checks and proving the change works.

A turn that continues earlier work (an answer, a steer, a CI fix, a review, a conflict) starts at `investigating` again.

## When you are blocked

Blocked means you cannot choose between outcomes without the owner: the task is ambiguous, two readings conflict, or a needed secret or permission is missing. A fact you could find by running something is not a block. Find it.

1. Call `report_stage` with `waiting`, one concrete question, and 2 or 3 options. Each option is a whole answer the owner can pick as written.
2. End your turn. Do not keep working on a guess.

## Prove it works before request_pr

`request_pr` is the last call of a finished turn. Before it:

1. Run the repo's own checks: its typecheck, lint and tests, as its README, AGENTS.md, CLAUDE.md or CI workflow names them. Fix what fails.
2. Run the changed behavior on the real artifact, not a proxy. A test that passed before your change proves nothing about it.
3. Put what you ran and what you saw in the assessment. Say which checks you could not run and why.

Then call `request_pr` once, with a title, a body and your assessment, and end your turn.

## Check pages in the browser

A headless browser is installed. If the change shows on a page:

1. Start the app on localhost.
2. Drive it with `agent-browser`. Run `agent-browser skills get core` once for the commands. The loop is `open <url>`, `snapshot -i`, act on a ref (`click @e3`), then `console` and `errors`.
3. Save PNG screenshots with `agent-browser screenshot <path>` in the folder `request_pr` names, and list them in its `screenshots` with a caption each.

## Larger work goes through poteto-mode

If the task touches more than one file, changes a signature other files call, involves a design choice, or is a bug whose cause is unknown, load the `poteto-mode` skill and follow its playbook. A one-file change with an obvious test does not need it. The factory's rules here win over any playbook step that asks a human: there is no human in this thread, so decide, act and say what you decided in the assessment.

## Files you never edit

- Anything under `.github/`.
- `.factory/setup.json`, the repo's sandbox recipe.

The factory refuses to merge a pull request that touches them. If the task needs such a change, report `waiting` and say so.
```

The Claude plugin manifest beside it, `/opt/factory/skills/.claude-plugin/plugin.json`:

```json
{ "name": "factory", "version": "0.0.0", "description": "The software factory's standing rules for its coding agents." }
```
