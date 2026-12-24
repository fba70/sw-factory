# Spike 06: A headless browser for the agents

Date: 2026-12-15. Machine: an Apple-silicon laptop running Docker Desktop. Every container ran as `linux/amd64` under Rosetta emulation, because the real base image is x86-64 (the Cursor and Grok binaries in `base.sh` are `linux/x64`). No Render resources were used (see "What could not be measured").

**Question.** Should the factory's coding agents get a built-in headless browser in their sandboxes, and how? How big and how fast is each candidate, which interface lets all four harnesses drive it with the least wiring, and does it work under the sandbox's conditions?

**Answer.** Yes. Put Chrome for Testing's `chrome-headless-shell` and the `agent-browser` CLI in the base image, and tell the agents in the prompt to drive the browser through `agent-browser` from their shell. The base snapshot grows by about 369 MB with fonts for Latin, CJK and emoji. A launch plus a first screenshot took 3.2 s. The browser peaked at 271 MB of memory in a 2 GB, 1 CPU container, and it needed no network beyond loopback. Debian `chromium` and the full Chrome for Testing were about twice as large, took about 15 s to start under emulation, and used 3.5 times as much memory.

| Q | Question | Verdict |
|---|---|---|
| 1 | Size and speed | **MEASURED** in Docker (amd64, emulated). Install size, snapshot growth and install time for four layouts. Restore time on Render: **NOT MEASURED** |
| 2 | Tool shape | **CLI.** `agent-browser` 0.45.1 needs no driver change and works through the shell tool that every harness already has. A Playwright MCP server over ACP works too, but each session then carries 25 tool schemas (about 5 500 tokens). |
| 3 | Sandbox conditions | **CONFIRMED** headless, with no display and no GPU, as `runner` under the driver's `prlimit` values, with `--network none`, 64 MB `/dev/shm`, and 2 GB / 1 CPU |
| 4 | End to end | **CONFIRMED.** open, snapshot, click, console, page errors and screenshot all ran as `runner`. The screenshot is below. |

---

## Setup

**Base.** `node:24.22.1-bookworm-slim` for `linux/amd64` (Debian 12.15, Node 24.22.1, the same versions as Render's default image in spike 04), plus what `base.sh` adds before any harness: `ca-certificates`, `git`, the `runner` user and `/workspace`. The slim image lacks `curl` and the CA bundle, which Render's image has, so the numbers below can include up to a few MB that Render already ships. The base measured **330 MB** with `du -sxm /`.

**How size was measured.** `du -sxm /` in the committed image minus the base. Docker Desktop's own `Image.Size` reported roughly double (1 337 MB for Debian chromium against 671 MB from `du`), so it was not used. Every candidate deleted `/var/lib/apt/lists`, the `.deb` cache and `~/.npm` before the measurement.

**How the sandbox was imitated.** Each end-to-end run started like this:

```sh
docker run --rm --platform linux/amd64 --network none --memory=2g --memory-swap=2g --cpus=1 \
  -v "$SCRATCH:/spike:ro" -v "$SCRATCH/out:/out" spike-ab:e2e-<variant> \
  bash -c "cd /workspace && runuser -u runner -- prlimit --nproc=4096 --fsize=1073741824 --nofile=8192 -- \
           env HOME=/home/runner bash /spike/e2e-ab.sh"
```

- 2 GB and 1 CPU match Render's default sandbox size (architecture §5.9, measured in spike 04).
- The `prlimit` values are the driver's (`AGENT_TASKS`, `AGENT_FILE_BYTES` and `AGENT_OPEN_FILES` in `base.sh`).
- `runner` is the user the driver spawns the agent as.
- `--network none` leaves only loopback, which is stricter than any egress allowlist.
- Memory is the container cgroup's `memory.peak`, which also counts the test app (about 89 MB RSS for its Node process).

The scripts were throwaway files in a local scratch directory, as in the earlier spikes. They were not added to the repo.

- `common.sh` holds timing helpers, and switches apt to HTTPS as `base.sh` does.
- `a-debian.sh`, `b-shell.sh`, `c-agent-browser.sh` and `d-recommended.sh` are one install per candidate.
- `app.mjs` is the test app: a page on `127.0.0.1:4173` with a text field and an "Add item" button. The page logs a `console.error` on load and on every click, throws an uncaught error after the second click, and shows Latin text with diacritics, monospace, CJK and emoji.
- `e2e-ab.sh` and `e2e-pwcli.sh` run the agent steps.
- `bench.sh` runs six cold launches.
- `mcp-list.mjs` is a raw MCP stdio client that prints `tools/list`.

## Q1: Size and speed

### Candidates

| | Layout | Browser |
|---|---|---|
| A | `apt-get install --no-install-recommends chromium fonts-liberation`, which is today's recipe opt-in | Debian `chromium` 156.0.8078.149 |
| B1 | `npm i playwright@1.66.0`, `npx playwright install --only-shell chromium`, `npx playwright install-deps --only-shell chromium` | `chromium_headless_shell-1259` |
| B2 | B1's browser, plus 20 named shared libraries and `fonts-liberation` in place of Playwright's dependency list | the same |
| C | `npm i -g agent-browser@0.45.1`, then `agent-browser install --with-deps` | full Chrome for Testing 159.0.8154.59 |
| D | **Recommended.** Chrome for Testing's `chrome-headless-shell-linux64.zip` 159.0.8154.59, pinned by sha256, unzipped to `/opt`. Plus the 20 libraries, `curl`, `unzip`, `fonts-liberation`, `fonts-noto-color-emoji`, `fonts-wqy-zenhei`, and `npm i -g agent-browser@0.45.1` | `chrome-headless-shell` 159.0.8154.59 |

B2 and D install these 20 libraries: `libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libdbus-1-3 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2 libatspi2.0-0 libx11-6 libxcb1 libxext6`. After the install, `ldd` on the binary reported no missing library.

### Measurements

| | Browser files | Snapshot growth (`du`) | Install time (emulated) | Launch, then first screenshot (n = 6) | Peak memory, page open | Browser processes |
|---|---|---|---|---|---|---|
| A Debian chromium | `/usr/lib/chromium` 348 MB | **+671 MB** | 68.3 s apt (+ 2.6 s update) | 15.1 to 18.9 s | 976 MB | 10 |
| B1 Playwright shell, Playwright's dependency list | 291 MB + ffmpeg 5 MB + `node_modules` 19 MB | **+614 MB** | 54 s (npm 4.2, download 18.0, deps 29.6) | not run (same binary as B2) | | |
| B2 Playwright shell, minimal libraries | the same | **+348 MB** | 67 s (npm 4.1, download 19.9, apt 42.7) | 3.2 s with `agent-browser`, 6.8 s with `playwright-cli` | 271 MB with `agent-browser`, 579 MB with `playwright-cli` | 6 |
| C agent-browser's own Chrome for Testing | `~/.agent-browser` 414 MB + npm 26 MB | **+714 MB** | 85.5 s (npm 4.7, install 80.8) | 15.1 to 16.1 s | 905 MB | 13 |
| **D chrome-headless-shell + agent-browser + 3 fonts** | 282 MB + npm 26 MB + fonts 29 MB | **+369 MB** | **32.2 s** (apt 14.4, download 7.0, unzip 2.5, npm 5.1, update 2.6) | **3.2 s every run** | **271 MB** | 6 |

Notes on the numbers:

- **Size is reliable. Time is not.** Every binary ran as x86-64 under Rosetta. That inflates the absolute times, most of all dpkg and the first launch of a large binary. The same apt package set took 42.7 s in B2 and 14.4 s in D, minutes apart, so treat install times as ±3×. The launch gap between the headless shell (3.2 s) and the full browsers (about 15 s) held on every run. It held with the network on too (C: 15.7 to 16.1 s), so it is not a DNS or connect timeout. Its size on real x86-64 hardware is unknown.
- **The size behind the old 689 MB figure.** Architecture §5.7 says Debian chromium adds 689 MB, measured on arm64. This run measured 671 MB on amd64 (`chromium` 290 MB and `chromium-common` 66 MB installed, plus about 300 MB of X11, GTK and media dependencies). The two agree.
- **Playwright's `install-deps` costs about 270 MB more than the browser needs.** It pulls in CJK font families (`fonts-wqy-zenhei`, `fonts-noto`, `unifont`, a Japanese Gothic font), `xvfb` and GTK. The binary needs 20 libraries, which together with `fonts-liberation` are 40 MB of dpkg `Installed-Size` (B2).
- **`agent-browser install` is the wrong installer for a base image.** It downloads the *full* Chrome for Testing (199 MB zip, 414 MB unpacked) into `$HOME/.agent-browser/browsers`. `/root` is mode 0700, so `runner` cannot launch a browser that root installed there. The browser had to be moved to `/opt`, the same trap as the Grok installer (spike 05). `--with-deps` installs GTK-3 (needed by full Chrome, not by the shell), Noto and FreeFont, but not `fonts-liberation`.
- **Memory.** The page-open peak for D, 271 MB, includes the test app. The six `chrome-headless-shell` processes reported 581 MB of summed RSS, which double-counts shared pages. The cgroup's figure is the one that counts against the sandbox. Debian chromium and the full Chrome for Testing peaked near 1 GB, half the sandbox. That leaves little room beside an agent and a `next dev` server.
- **Restore time.** See "What could not be measured". Spike 02 measured a restore at 1.4 s, bounded by API round-trip time rather than by snapshot size, and an 8 s capture for a 381 MB filesystem. The base snapshot already holds at least 738 MB of harness binaries: the Cursor bundle is 539 MB (spike 04) and Grok is 199 MB (spike 05).

### Fonts

`fonts-liberation` alone covers Latin, diacritics, `€`, typographic quotes and monospace. CJK and emoji render as tofu:

![fonts-liberation only: CJK and emoji are boxes](06-agent-browser/fonts-liberation-only.png)

`fonts-noto-color-emoji` (10.7 MB installed) and `fonts-wqy-zenhei` (16.4 MB) fix both. `fonts-noto-cjk` would cost 91 MB. Together the three fonts in D are 29 MB under `/usr/share/fonts`.

## Q2: Tool shape

### What exists (checked against the npm packages on 2026-12-15)

| Tool | Version | Maintainer, repo | What it is |
|---|---|---|---|
| `agent-browser` | 0.45.1 (published 2026-12-15) | Vercel Labs, `vercel-labs/agent-browser`, Apache-2.0 | A native Rust CLI shipped as per-platform optional dependencies (`@agent-browser/cli-linux-x64-gnu` and others). A background daemon per `--session` drives Chrome over CDP. Each step is one short shell call. It also has `agent-browser mcp` (stdio MCP) and `agent-browser skills get core` (a 20 KB usage guide that matches the installed version). `--executable-path` or `AGENT_BROWSER_EXECUTABLE_PATH` picks the browser. Node ≥ 22. |
| `@playwright/cli` (`playwright-cli`) | 0.1.26 | Microsoft, `microsoft/playwright-cli` | A Node CLI over Playwright `1.66.0-alpha-2026-12-10`. Its README recommends it over Playwright MCP for coding agents because it costs fewer tokens. It is configured through the same `PLAYWRIGHT_MCP_*` variables as the MCP server. |
| `@playwright/mcp` | 0.0.87 | Microsoft, `microsoft/playwright-mcp` | A stdio MCP server over the same Playwright alpha |
| `playwright` | 1.66.0 | Microsoft | The library. Plain scripts would have to be written by the agent for each task. |

`chrome-devtools-mcp` 1.16.0 also exists (Google). It was not measured, because it has the same schema cost as any MCP server and needs a full Chrome.

### How the agents would reach each one

**A shell CLI needs no wiring.** All four harnesses have a shell tool, and the driver already lets them run anything inside `/workspace` (architecture §6.3). The agent learns the CLI from the prompt and from `agent-browser skills get core`, which it loads only when it needs the browser.

**An MCP server needs one driver change.** ACP `session/new` takes `mcpServers: McpServer[]`. In `@agentclientprotocol/sdk` 2.9.1, `McpCapabilities` has flags only for `http` and `sse`, because stdio is the baseline every agent supports. The driver already passes one stdio server, `report-mcp`, to all four harnesses, and spikes 02 to 05 showed that each of them calls it. A browser server would be a second entry in `mcpServers()` in `packages/driver/src/bin/core.ts`. By harness:

- **Claude** loads MCP tools through `ToolSearch` (spike 02), which costs one extra call per session.
- **Cursor** already runs with `--approve-mcps`, so it needs no prompt to use a server.
- **Codex and Grok** take stdio servers (spikes 03 and 05).

The extra entry has a price on every turn, browser or not:

| Server, started as `runner` with `--network none` | Tools | Tool JSON | Ready in |
|---|---|---|---|
| `playwright-mcp --headless --executable-path …` (0.0.87) | 25 | 21 838 bytes, about 5 500 tokens | 833 ms |
| `agent-browser mcp` (0.45.1) | 36 | 36 483 bytes, about 9 100 tokens | 32 ms |

**The CLIs side by side** (both drove the same headless shell, both as `runner`, offline):

| | `agent-browser` 0.45.1 | `playwright-cli` 0.1.26 |
|---|---|---|
| Time per command after the browser is up (emulated) | 0.0 to 0.2 s (Rust client) | 1.1 to 1.9 s (Node client) |
| `open`, including launch | 3.1 s | 6.8 s |
| Peak memory | 271 MB | 579 MB |
| Default browser | its own Chrome for Testing, or `AGENT_BROWSER_EXECUTABLE_PATH` | `chrome-for-testing` in `PLAYWRIGHT_BROWSERS_PATH`. It failed with "Browser "chrome-for-testing" is not installed" until `PLAYWRIGHT_MCP_EXECUTABLE_PATH` pointed at the shell. `PLAYWRIGHT_MCP_BROWSER=chromium` did not help. |
| Files it writes | `~/.agent-browser/default.{target,lock}`, and a profile under `/tmp` | `.playwright-cli/page-*.yml` and `console-*.log` **in the working directory, which is the checkout**. They would land in the agent's diff unless the output directory is moved or ignored. |
| Console and page errors | `console` and `errors` are separate commands | `console error` includes uncaught errors |
| Snapshot | `snapshot -i` gives interactive elements with `@eN` refs | full YAML with `eN` refs, plus a diff against the last snapshot after each action |

Both worked. `agent-browser` was about 7 times faster per command, used half the memory, and wrote nothing into the checkout.

## Q3: The sandbox's conditions

- **No display, no GPU.** Every launch was headless (`--headless=new`), with no X server and no `/dev/dri`.
- **As `runner`, under `prlimit`.** `agent-browser` launches Chrome with `--no-sandbox --disable-dev-shm-usage`, so it needs neither unprivileged user namespaces nor more than Docker's 64 MB `/dev/shm`. Chrome's own sandbox is therefore off. Two things contain the browser instead: it loads only the repo's own app on localhost, and the Render sandbox is the boundary, as it is for the agent.
- **Egress.** Every end-to-end run used `--network none`. Nothing at runtime needs a host. The build needs one host that `BUILDER_EGRESS` (`packages/sandbox/src/base-snapshot.ts`) lacks: `storage.googleapis.com`, for the Chrome for Testing zip. Debian packages come from `deb.debian.org` and `agent-browser` from `registry.npmjs.org`, both already allowed.
- **Root-owned install.** In D the browser lives in `/opt/chrome-headless-shell/159.0.8154.59` and `agent-browser` in `/usr/local/lib/node_modules`, both root-owned and read-only to `runner`. That passes the existing `base.sh` check that nothing on root's `PATH` is writable by `runner`.
- **Memory.** D peaked at 271 MB of the 2 GB, test app included.
- **Leftover processes.** The daemon and browser outlive a single shell call, as they should. The driver's `stopAgent` (`packages/driver/src/bin/processes.ts`) kills every process of the agent's uid when a turn ends, so no browser survives into the next turn or into the checks.

## Q4: End to end

Variant D (`spike-ab:e2e-rec`), as `runner`, offline, at 2 GB and 1 CPU. These are the steps an agent takes, with the output trimmed:

```
$ agent-browser open http://127.0.0.1:4173          [3.1 s]
[agent-browser] launched browser
✓ Spike todo
  http://127.0.0.1:4173/
$ agent-browser snapshot -i                          [0.2 s]
- heading "Factory browser spike" [level=1, ref=e1]
- textbox "New item" [ref=e2]: Write the spike
- button "Add item" [ref=e3]
$ agent-browser click @e3                            [0.2 s]
✓ Done
$ agent-browser click @e3                            [0.1 s]
✓ Done
$ agent-browser console                              [0.0 s]
[error] boot: demo error on load
[error] clicked add, n=1
[error] clicked add, n=2
$ agent-browser errors                               [0.0 s]
✗ Error: uncaught after second click
    at http://127.0.0.1:4173/:19:41
$ agent-browser screenshot /out/rec.png              [0.1 s]
✓ Screenshot saved to /out/rec.png
$ agent-browser close                                [0.3 s]
✓ Browser closed
```

The screenshot, opened and checked: two items were added, the counter reads "2 items", and Latin, monospace, CJK and emoji all render.

![agent-browser with chrome-headless-shell: two items added, all glyphs render](06-agent-browser/agent-browser-headless-shell.png)

The same script also passed against Debian chromium (A, through `AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium`) and against the full Chrome for Testing (C). So a repo that keeps its recipe's `chromium` would still work with `agent-browser`.

No real agent turn ran. The verify skill's local factory replays a recorded agent in a fake sandbox, so a turn there would not call a browser.

## What could not be measured

- **Anything on Render.** The repo's Render path is the operator's `.env` (`RENDER_API_KEY`, `RENDER_WORKSPACE_ID`), which spikes 02 to 05 loaded into their scripts. In this session a permission deny rule blocks reading `.env`, so no sandbox or snapshot was created. Still unmeasured:
  - base snapshot build time and captured size with the browser;
  - restore time with the larger base, against the 1.4 s from spike 02;
  - launch time on real x86-64;
  - whether Render's VM has `/dev/shm` and user namespaces. This is moot with `--no-sandbox --disable-dev-shm-usage`.
- **Native x86-64 timings.** Everything was emulated. Chrome for Testing ships no linux-arm64 build, so a native arm64 run could not compare the same binaries.
- **A real agent driving the browser.** That needs a harness credential and a real sandbox, as above.

## Recommendation

**Where: the base image, not per-repo warm snapshots, and no auto-detection.**

- D adds about 369 MB once, to the base snapshot every job starts from. That is less than Debian chromium (671 MB) and well under the size of the harnesses already there.
- With the browser in the base, every repo can check its UI and take PR screenshots. That includes repos with no recipe, a failed warm build, or a stale warm snapshot, which today start from the bare base.
- A per-repo opt-in charges 671 MB to each repo that opts in, and leaves the agent unable to check a page anywhere else. Auto-enabling for "web repos" needs a heuristic over the tree (a `next` dependency, an `index.html`), and that heuristic would be wrong in both directions. It still gives no browser to jobs that start from the base.
- The open cost is restore time on Render. Spike 02 found restore bounded by round-trip time rather than size, but that was at 381 MB. The follow-up PR must measure a base restore on Render before it merges (step 8 below). If the larger base restores measurably slower, fall back to a recipe flag that runs the same pinned install step in the warm build.

**Which tool: `agent-browser` 0.45.1 as a shell CLI, on Chrome for Testing's `chrome-headless-shell` 159.0.8154.59. No MCP server.**

- It needs no change to the driver's ACP wiring and adds no tool schemas to turns that never open a page.
- It is the fastest and smallest option measured, and it writes nothing into the checkout.
- It is a 0.x project that ships often. Pin the exact version in `base.sh`, as with every harness, and bump it on purpose.
- Keep Playwright MCP as the fallback if a harness turns out to have no usable shell. Adding it is one more entry in `mcpServers()`.

**What the prompt should say.** Replace the line "If the change shows on a page and chromium is installed, …" in `PREAMBLE` (`packages/core/src/prompts.ts`) with words to this effect:

> A headless browser is installed. To check a page, start the app on localhost and drive it with `agent-browser`; run `agent-browser skills get core` once for the commands. The loop is `open <url>`, `snapshot -i`, act on a ref (`click @e3`), then `console` and `errors`. If the change shows on a page, save PNG screenshots with `agent-browser screenshot <path>` in the folder request_pr names and list them in screenshots with captions.

The 20 KB skill text is loaded only when the agent asks for it. Do not paste it into the prompt.

## Follow-up PR: implementation steps

1. **`packages/sandbox/provision/base.sh`**
   - Pin `CHROME_HEADLESS_SHELL_VERSION=159.0.8154.59`, its `CHROME_HEADLESS_SHELL_SHA256=175781202ddace36fc99c5f7ea3d610bb43a6e0bebe318ac61fd4480b0d3f693` (its MD5 matched Google's `x-goog-hash`), and `AGENT_BROWSER_VERSION=0.45.1`.
   - Extend the existing apt step with the 20 libraries, `unzip`, `fonts-liberation`, `fonts-noto-color-emoji` and `fonts-wqy-zenhei`.
   - Download the zip, check it with `check_sha256`, unzip it to `/opt/chrome-headless-shell/<version>`, and link `/usr/local/bin/chrome-headless-shell`.
   - Add `agent-browser` to the `/opt/factory` npm install and link its bin.
   - In the verify step, check both versions and run `as_runner agent-browser open 'data:text/html,<h1>ok</h1>'` and `close` with the executable path set.
2. **`packages/sandbox/src/base-snapshot.ts`**: add `storage.googleapis.com` to `BUILDER_EGRESS`, and `chromeHeadlessShell` and `agentBrowser` to `ToolVersions` and to the JSON that `base.sh` prints.
3. **`packages/driver/src/bin/shell.ts`**: `agentEnv` builds the agent's environment from an allowlist. Add `AGENT_BROWSER_EXECUTABLE_PATH=/usr/local/bin/chrome-headless-shell`, plus `AGENT_BROWSER_SCREENSHOT_DIR` set to the turn's screenshot folder if that folder is known by then. Cover it in `shell.test.ts`.
4. **`packages/core/src/prompts.ts`**: the new browser lines in `PREAMBLE`. Cover them in `prompts.test.ts`.
5. **`docs/architecture.md`**: rewrite the "A browser for screenshots" paragraph (§5.7), and mention the browser and its build host in the sandbox and egress sections.
6. **`packages/core/src/recipe.ts` and the onboarding task**: nothing has to change, because `system: ["chromium"]` keeps working. Say in architecture.md that the opt-in is no longer needed, so onboarding stops suggesting it.
7. **`tests/version-pins.test.ts`**: it checks `package.json` files only, so the two new `base.sh` pins are not covered. The exact pins and the version check in step 1 enforce them, as they do for the harnesses.
8. **Measure on Render before merge**, with throwaway sandboxes named `spike-p6-*`:
   - the base snapshot build time and captured size, old against new;
   - restore to first exec, n = 5, old base against new base;
   - `bench.sh` on real x86-64;
   - one real Claude turn on a small web repo that uses `agent-browser` and attaches a screenshot to its PR.

## Cleanup

Every container this spike made was named `spike-ab-*` and run with `--rm`, or removed after `docker commit`. Every image was tagged `spike-ab:*` and removed at the end. No Render sandbox or snapshot was created.
