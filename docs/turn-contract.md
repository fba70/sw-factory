# The turn contract

How one agent turn starts, streams, ends and recovers after a crash. The code is the source of truth for every signature. This doc holds the rules that several files keep together, and why they are safe.

One line: **the turn stream in Postgres is the only cursor.** The driver numbers every line of its log (`seq` 1, 2, 3, …). The ingester stores line `seq` on stream `turn:<turnId>` at stream version `seq`, so a duplicate hits an idempotency key and a gap hits a version fence. The next slice, a retry or a second run asks the database for the stream head and follows from there. A run is a pure step machine over facts, and every side effect has its fact on the attempt stream before or after it, as the table in §4.2 says.

## Problem

A turn crosses four process boundaries: browser, dashboard, pipeline and sandbox. Three of them end by design:

- **A pipeline function lives 800 s at most**, and a turn may take 3 hours. So a run is a chain of slices ([architecture §5.1](architecture.md#51-pipeline-tasks)), and going on in a new process is the normal path, not the crash path.
- **A function can die at any instant**, in the middle of a write or an exec.
- **A sandbox stops when no work uses it.** Its files stay. Its processes end.

The requirement (prd §6.1) is exact: whatever dies, the next slice reattaches to the driver that is still running, and the Postgres log holds every driver event exactly once.

Constraints the shape must honor:

- **Exec is a viewer and the file is the truth.** The driver runs detached, so it survives the exec that started it and the function that watched it. Aborting an exec does not promise that the command stopped. Liveness comes from a pid record, never `pgrep -f`.
- **Lines are ASCII-escaped**, so a string's length equals its byte count and no character straddles a chunk of output.
- **Buffered exec keeps only the end of a large output.** Anything larger goes through `readFile`.
- **The sandbox is untrusted** (architecture §9). A log line must not be able to forge factory events, the branch, the base or the repo.

## Usage (caller's view)

> A **turn** is one agent prompt-to-stop inside a job attempt's sandbox. A claim or the reactor records `turn.requested` and starts the `runTurn` task with the turn id. `runTurn` loops: load the turn's facts, ask `nextTurnStep` (pure, `packages/core`) what to do, do that one thing, and record one fact. When its slice is over, it returns, and the next slice does the same. The in-sandbox driver writes every event as one numbered ASCII line of its log, and `runTurn` follows that log. Line `seq` is stored on stream `turn:<turnId>` at version `seq`. **To resume, ask the database for the stream head, never the sandbox.**
>
> - Only `appendTurnLines` writes turn streams.
> - Only `recordTurnFact` writes turn lifecycle facts.
> - Only `moveStage` calls `decideStage`.
>
> To add an agent event, add a spec to `packages/events/src/agent.ts`. The line codec, the store, the feed and the exhaustive `switch` statements then pick it up, or the build fails.

The run itself, in `packages/pipeline/src/turn/run-turn.ts`, shortened:

```ts
for (;;) {
  const progress = await loadTurnProgress(deps.db, turnId);   // facts from the attempt and turn streams
  const step = nextTurnStep(progress);                        // pure, packages/core
  if (step.kind === "finished") return done({ turnId, outcome: step.outcome });
  if ((await performTurnStep(deps, progress, step, runId)) === "slice_over") return resumeIn(0);
  if (deps.slice.leftMs() <= 0) return resumeIn(0);
}
```

The next slice, a retry, a revived run and a zombie all call the same function. They see the same facts and choose the same step. There is no "resume mode".

The driver, as the run sees it (`@factory/driver/host`):

```ts
const host = driverHost(deps.sandboxes, sandboxId);       // installs its content-addressed bundle before its first command
await host.putInput(turnId, input);                       // a claimed turn's input is left alone
const started = await host.start(turnId);                 // idempotent: one driver per turn, ever
const end = await host.follow(turnId, after, onLine);     // one bounded segment of complete lines after `after`
```

The agent, inside the sandbox:

```
report_stage({ stage: "implementing", summary: "Adding the price formatter" })
→ tool result "Recorded as event 41."
→ log line {"v":1,"seq":41,"at":"…","type":"stage.reported","p":{"stage":"implementing","summary":"Adding the price formatter"}}
```

## Shape

### Module map

| Question | File |
|---|---|
| What does the run do next? | `packages/core/src/turns.ts` (`nextTurnStep`, `outcomeOf`, `OUTCOMES`) |
| When does a slice end, and what follows it? | `packages/core/src/task-run.ts`, `apps/web/src/pipeline/workflow.ts` |
| How is each step done? | `packages/pipeline/src/turn/run-turn.ts` and the files beside it |
| How are lines followed and stored? | `packages/pipeline/src/turn/stream-turn.ts`, `packages/pipeline/src/turn/ingest.ts` |
| Why did a line land twice? | `packages/db/src/turn-log.ts` |
| Who writes a turn's facts? | `packages/db/src/turns.ts` |
| Who moves a job's stage? | `packages/db/src/stage.ts` |
| How is a dead run replaced? | `packages/db/src/dispatch.ts`, `packages/core/src/dispatch.ts` |
| What are the paths, commands and input of the driver? | `packages/driver/src/protocol.ts` (private to the package), `packages/driver/src/host.ts` |
| What did the agent's update become? | `packages/driver/src/bin/core.ts` |
| What does the browser see? | `packages/db/src/feed.ts`, `apps/web/src/live/timeline.ts` |

### 1. The event union (`packages/events`)

Every event has a spec: a type, a version, the kind of stream it belongs to and a zod payload. The stream kind is behind two guarantees:

- `insertEvents` refuses an event on the wrong kind of stream.
- Only specs of kind `turn` can appear in a log line, so a line cannot forge `job.stage_changed`.

`agent.ts` holds the turn stream's vocabulary, one spec per kind of line. `factory.ts` holds the facts that the dashboard and the pipeline write. `registry.ts` lists both, and every type is derived from those lists. A registry test finds each exported spec and fails when one is missing from the lists, repeats a type, sits in the wrong list, or could have a payload larger than a line may be.

`limits.ts` holds the size limits once. The zod schemas and the driver's `clip()` read the same constants.

Four lines matter most to this contract:

- `stage.reported` and `pr.requested` come from the agent's two report tools.
- `agent.usage` holds the session's cumulative cost when the agent reports one. It is advisory, since the agent controls its own output (architecture §5.9).
- `driver.finished` is the terminal line. It is always last, and exactly once in a complete log. `stopped_by` names the control that stopped the turn.
- `line.rejected` is written by the ingester, never by the driver, for a well-formed line whose type or payload this build does not accept. It keeps `seq` dense.

### 2. The log line format and the follow protocol

**Framing.** One JSON object per line, `\n`-terminated, written with a single `write(2)` on an `O_APPEND` descriptor:

```
{"v":1,"seq":7,"at":"2026-12-24T10:02:11.120Z","type":"tool.started","p":{"call_id":"toolu_01","title":"Write hello.txt","kind":"edit","input":"{\"path\":\"hello.txt\"}"}}
```

- `encodeLine(seq, at, event)` checks `p` against the spec and escapes every UTF-16 unit outside `0x20..0x7E` as `\uXXXX`. The line is pure printable ASCII with no raw newline.
- A line is at most `MAX_LINE_BYTES` (200,000), below the store's payload cap. The driver clips each text field first.
- `seq` is the line number. It starts at 1 and grows by exactly 1 per line. Every line is stored; there is no live-only line.
- Nothing follows `driver.finished`.

**`parseLine(raw)`** works in three tiers:

- A broken envelope throws `LineProtocolError`: non-ASCII, oversize, not JSON, or a wrong `v`, `seq`, `at`, `type` or `p`. The turn ends `failed_protocol`, because the numbering can no longer be trusted. The good lines before it are still stored.
- A good envelope with an unknown type or a bad payload becomes `rejected`, stored as `line.rejected` at that `seq`. A newer driver talking to an older build loses detail, not the turn.
- Otherwise it returns the event. NUL and unpaired surrogates become U+FFFD first, because Postgres `jsonb` refuses them.

**Exactly once.**

- Line `seq` of turn `t` is appended to `turn:<t>` with `expectedVersion: seq - 1` and the key `turn:<t>#<seq>`.
- A second ingest of the same line hits the key. It returns the first row with `inserted: false`, and nothing else happens.
- A skipped line makes the next append fail with `VersionConflict`, loudly.

So the key gives "no duplicates" and the fence gives "no gaps", and both live in the database. The first stored row is the truth.

**The cursor is `turnHead(turnId)`**, the highest stream version of `turn:<t>`. No column holds it, and nothing else writes it. Byte offsets exist only inside the follower process.

**Paths.** [Architecture §6.1](architecture.md#61-layout-inside-the-sandbox) shows the layout. Everything of a turn is in `/opt/factory/turns/<turnId>/`, owned by root, which the agent can read in part and never write.

**Commands** (built only by `protocol.ts`, run only through `DriverHost`):

| Command | Behavior | Result |
|---|---|---|
| `driver sweep <turn>` | Ends every process that earlier work left running as the agent user, once per turn, and marks the turn swept. It runs before the recipe's `start` commands, so that `start` below leaves alone what they began | nothing |
| `driver start <turn>` | No `input.json` gives `no_input`. Another protocol gives `protocol_mismatch`. An owner that is alive gives `running`. A dead owner gives `finished` when the log has its terminal line, else `lost`: a driver is never restarted. With no owner it sweeps unless the turn is swept, spawns `run` detached, and waits up to 10 s for the claim: `started`, else `start_failed` with the end of `driver.err` | one JSON line |
| `driver run <turn>` | Claims the turn with `link(2)` to `owner.json`. The loser exits and spawns nothing. The winner reads `input.json`, writes it back with the credential spent, and only then runs the turn (§3) | detached |
| `driver follow <turn> --after <seq> --max-ms <ms>` | **A pure viewer: it never starts anything.** It skips `after` complete lines, checks the next line's `seq`, and prints new complete lines every 200 ms. It exits `finished` after the terminal line, `lost` when the owner is dead and no line is left, `not_started` with no owner, `paused` at `--max-ms` | lines on stdout, and an exit code of `FOLLOW_EXIT` |
| `driver reap <turn>` | Stops the agent, everything it started, and the driver. Safe on any state | JSON |
| `driver changes`, `driver screenshots` | Write the change set and the claimed screenshots to a file that the host downloads (§6) | a summary, or nothing |

**Liveness without `pgrep`.** The owner is alive when the machine's boot id is the one in `owner.json` and `/proc/<pid>/stat` shows the same start ticks and no zombie. This survives a reused pid. A sandbox that stopped and started again has another boot id, so its driver reads as dead, which it is.

**Why bounded segments.** A follower exits at `--max-ms`, which is what is left of the slice, at most the slice's 5-minute budget. The next slice follows from the stored head. So a reattach happens every few minutes in every long turn, and a crash takes no path of its own. A killed function leaves at most one follower behind, which reads and changes nothing.

### 3. The driver (in the sandbox)

**Process model.**

```
exec (short, by host.start)  node driver.mjs start <t>
                                 └─ spawn(detached) node driver.mjs run <t>     ← claims owner.json via link(2); root
                                        ├─ spawn(runner, own process group) the harness's ACP agent   (ACP over stdio)
                                        │     └─ node report-mcp.mjs                                  (stdio MCP; runner) ──► report.sock
                                        ├─ LogWriter → events.jsonl
                                        └─ polls control/
exec (held, by host.follow)  node driver.mjs follow <t> --after <s> --max-ms <ms>   ← a viewer; many may overlap harmlessly
```

- **One driver per turn, ever.** `owner.json` is never removed. Two concurrent `start` calls, from a zombie run and its retry, can both spawn `run`, but exactly one wins the link. A lost driver is never restarted. Its turn ends `failed_lost`, and a later turn can resume the session.
- **The agent runs as `runner`, under limits** (`bin/limits.ts`), with an explicit env: the harness's own settings and the turn's credential. The driver, its log and `/opt/factory` belong to root, so the agent can read its log but cannot forge or truncate it, and cannot signal the driver.
- **The credential** comes in `input.auth`, one of four kinds. `gateway` holds no secret: the agent gets a placeholder and the sandbox's firewall adds the key ([architecture §8](architecture.md#8-credentials)). `api_key` and `oauth_token` go into the agent's env. `file` is a Codex login file, written as `runner` into the agent's credentials folder. Before the agent starts, `input.json` is rewritten with the credential `spent`: only fingerprints stay, which `openPr` later scans the change set for.
- **The report server is the agent's child**, so it also runs as `runner`. That is why it reaches the driver over a socket instead of writing the log.
- **Caps.** The driver ends a turn with `stop: "error"` and a `limit_reached` notice when the agent sends more than 50 reports, comes near its process limit, or the log passes its line or byte cap (`TURN_LIMITS`).
- **Scrubbing.** The log writer replaces every secret value the driver holds in each event, then redacts credential-shaped text in tool input and output.

`DRIVER_PROTOCOL` is what a follower checks in `owner.json` before it reads a running driver's log or writes its controls. Bump it when those change. A change of `TurnInput` alone needs no bump: the strict parse already answers an `input.json` of another shape with `protocol_mismatch`.

**The pure reducer** (`bin/core.ts`). `driverStep(state, input)` returns the next state and the outputs. It holds the whole ACP lifecycle without a process or a socket, so recorded frames can test it:

1. `initialize`, then `session/load` when the input names a session and the agent can load one, else `session/new`. The report server is always in `mcpServers`. A load that fails falls back to a new session with a warning.
2. After a new session, the harness's mode (`bypassPermissions` for Claude). Then, for a harness that takes its model through the session (Codex), the model. A failure of the mode ends the turn, so a broken image never leaves an agent waiting for a permission nobody can give.
3. `session.ready`, `prompt.sent`, then `session/prompt`.
4. Updates during a load are replayed history and are dropped. Every other update is normalized through the table below.
5. When the prompt resolves: flush the open message, write `agent.usage` if the cost moved, stop everything the agent started, then write `driver.finished`. The sweep comes first, because the host may start the next turn as soon as it sees the terminal line.
6. A `stop` control sends `session/cancel` and waits up to 30 s, then kills the agent. Either way the turn ends `stopped` with the control's id.
7. An agent that exits by itself ends the turn `agent_exited`. An uncaught error in the driver writes `driver.finished error`. If even that fails, the follower reports `lost`.
8. A credential that the provider refuses ends the turn `credential_rejected`, which `outcomeOf` reads as `failed_start`, and the notice asks to reconnect. On the gateway the key is the factory's, so the notice is `gateway_refused`, names `AI_GATEWAY_API_KEY`, and the turn fails like any other agent error.

| ACP `sessionUpdate` | Line |
|---|---|
| `agent_message_chunk`, `agent_thought_chunk` | buffered, then `agent.message` (part n) on a role change, any other update, 1 s after the first character, 4,000 characters, or the prompt's end |
| `tool_call` | `tool.started` |
| `tool_call_update` with `completed` or `failed` | `tool.finished`. An unseen call id gets a `tool.started` first |
| `plan` | `agent.plan`, unless it repeats the last one |
| `usage_update` with a cost | `agent.usage`, when the cost changed |
| other known updates | none |
| anything else | one `driver.notice` per kind per turn |

**The report socket.** Each connection carries one JSON request and one reply. The driver parses the request, writes the line, and only then answers `{ ok: true, seq }`. An invalid call becomes a tool error that names the problem, so the agent can fix it. With no socket the tool says "The factory is not listening. End your turn." A connection that sends no whole request within 5 s is closed, so a silent one cannot keep the driver alive.

**Controls: stop, cancel and steer.** The reactor uploads a `ControlMessage` to `control/<controlId>.json`. The driver records `control.received` and applies each id once, in name order. A file that does not parse yet is tried again for 5 s, then ignored with a notice. `cancel` ends the turn `interrupted`. `steer` cancels the prompt and starts the next one in the same session with the person's message.

### 4. The `runTurn` task

#### 4.1 The state machine (`packages/core/src/turns.ts`)

`loadTurnProgress` folds everything `runTurn` decides from: the attempt's facts, the turn's facts and the head of the turn stream, read in one repeatable-read transaction. `nextTurnStep(progress)` is pure and total. The same progress always yields the same step, which is what makes every retry converge. The rows are checked in order, and the first match wins:

| Progress | Step |
|---|---|
| ended `done`, the PR not settled, and the last report is not `waiting` (`turnOpensPr`) | `dispatch_pr` |
| ended | `finished` |
| `driver.finished` is stored | `end_turn(outcomeOf(finished))` |
| sandbox `none` | `reserve_sandbox` |
| sandbox `reserved` | `attach_sandbox` |
| no workspace | `prepare_workspace` |
| `setup` `pending` | `setup_workspace` |
| `setup` `failed` | `end_turn(failed_setup)` |
| turn pending, kind `conflict`, base not refreshed | `refresh_base` |
| turn pending | `start_turn` |
| turn running | `follow(after: ingestedSeq, deadline)` |

`follow` can also end with something the log does not hold: the driver is `lost` or never started, a protocol error, the sandbox is gone, or the hard deadline passed. A reload would not see that, so `performTurnStep` turns it straight into the turn's end. The fact is idempotent by its key, so a crash in between converges.

The setup rows apply only to an attempt whose `sandbox.reserved` pinned a recipe. Its first turn runs setup once, before the agent starts. Later turns find `setup` `ok`.

#### 4.2 Facts and side effects (`recordTurnFact` in `packages/db/src/turns.ts`)

`recordTurnFact` is the only writer of turn lifecycle facts. In one transaction it appends to `attempt:<job>#<n>` with the version it loaded and the fact's own key, and applies the fact's effect only when the row was inserted. It answers `recorded`, `already` or `conflict`; on a conflict the caller reloads.

| Step | Side effect | Fact | Why a retry or a zombie is safe |
|---|---|---|---|
| `reserve_sandbox` | none | `sandbox.reserved { name, recipe_hash }`, once per attempt. It pins the repo's current recipe, or null | fenced and keyed. A retry's pin loses to the first, so the policy and the setup of an attempt use one recipe |
| `attach_sandbox` | list by name and adopt, else create: from the warm snapshot, or the agent image when there is none | `sandbox.attached { sandbox_id, snapshot_id, credential }`, `snapshot_id` null for the image | a crash after create is found by name. If two runs both create, the fence picks one winner and the loser **terminates its own** |
| `prepare_workspace` | clone, or a scratch checkout | `workspace.prepared { path, base_sha, mode }` | an existing checkout is reused. The agent has not started, so `HEAD` is still the base |
| `setup_workspace` | launch the recipe's setup detached, under a lock and a 20-minute limit, and wait for its exit code, over as many slices as it takes | `workspace.set_up { ok }`, or the step, the exit code and a scrubbed excerpt | a launch that finds the exit code or the held lock starts nothing, so setup ends once per sandbox. When the sandbox stopped in the middle, no process holds the lock and no code exists, so the next launch runs it again |
| `refresh_base` | fetch `main` into the checkout | `base.refreshed { turn_id, base_sha }` | the fetch converges |
| `start_turn` | set the sandbox's timeout again, run the recipe's `start` commands once for this turn, upload `input.json` | `turn.started { run_id, sandbox_id, deadline, credential }` | the commands have an exit code of their own, a claimed input is left alone, and the fact is fenced |
| `follow` | `host.start`, then follow. The driver starts here | per line: `turn:<t>` rows and stage effects, in one transaction | the stream head is the cursor, and the claim is `link(2)` |
| `end_turn` | seal back a login file that Codex refreshed. After any end the log does not hold, `host.reap` first, unless the sandbox is gone | `turn.ended { outcome, last_seq, cost_usd }`, and the job's move to `failed` when the outcome says so (`OUTCOMES`) | the key returns the first. Effects run only for an inserted row |
| `dispatch_pr` | start `openPr` under the key `openPr:<turn>` | `pr.dispatched { request_seq, run_id }` | the key returns the first run. The fact stops the step from being chosen again |

`dispatch_pr` records its fact *after* its side effect. With the fact first, a crash would leave the turn dispatched with no run, and nothing would choose the step again. `reserve_sandbox` is the opposite: the name is stored before the sandbox exists, so no crash can leave one that we cannot find.

**The job sandbox.**

- Its name is `sandboxNameOf(job, attempt)`: `fx-` and 24 characters of a hash. Later turns of the attempt use the same one.
- Its network policy is set at create and stays: the base allow-list, the hosts of the harness's credential, and the pinned recipe's hosts. On AI Gateway the policy also carries the key, as a header the firewall adds.
- It has no env of its own.
- It is persistent: a stop keeps its files. Its timeout is 5 hours, above a turn's 3-hour limit, and `start_turn` sets it again. So the platform stops only a sandbox that the factory forgot, and even then the files stay.
- When the run finishes and nothing else uses the sandbox, the run stops it (`stopIfIdle`). A lock spans the check and the stop, and a run that begins waits for that lock (`afterIdleStop`), so no stop lands on fresh work.

**After a stop, processes are gone.** The next exec starts the sandbox again with its files. That is why a turn's driver, the recipe's `start` commands and every tool belong to one turn, and why the agent's session must be loaded from its files.

**Workspace modes.** `clone` is the real one: a read-only token is minted for one repo, uploaded to a root-only file, used by the prepare script and revoked. The script then checks that nothing git can write holds the token. `scratch`, for tests and operator turns, makes an empty repo.

**Deadline.** A turn may take 3 hours (`TURN_DEADLINE_MS`). The deadline is in `turn.started`, so neither a slice nor a retry resets it.

1. Past the deadline, `streamTurn` uploads the control `deadline` before each segment and keeps following. The fixed id makes the upload idempotent.
2. The driver ends the turn `stopped` by `deadline`, which reads as `stopped_deadline`.
3. If no `driver.finished` arrives within 2 more minutes, the run follows once more from the stored head, then reaps and records `stopped_deadline`. The last follow means that a driver that had already finished keeps its own outcome.

An attempt of the task may take 4 hours over all its slices, which covers the deadline and setup.

#### 4.3 Streaming and ingesting

`streamTurn` calls `host.start`, then follows in segments from the ingester's stored head until one of these:

- The terminal line is stored: `finished`. The reload then decides `end_turn`.
- The slice's time is used up: `slice_over`. The run returns, and the next slice calls `streamTurn` again. The driver does not notice.
- A segment `dropped` (a lost connection, a timeout, a 5xx): wait 1, 2, 4 … 30 s and reattach. A failed start is retried the same way, 5 times.
- The sandbox answers that it is gone: `sandbox_gone`.
- The follower exits `finished` but the terminal line was not stored: a protocol error, since every line before it is stored.

`TurnIngester` parses lines and stores them in batches of 50 lines or 250 ms, one batch at a time. A batch is one transaction: `appendTurnLines`, then the effect of each inserted row. More than 5,000 waiting lines abort the exec until they are stored. A commit that fails stops the ingester and throws, and the run retries from the stream head.

Two rules keep stage effects safe across a kill:

- **Effects run only for rows inserted by this call.** A `stage.reported` that is read again never reaches `decideStage`, so a replay cannot move a job backwards.
- **A move's time is the row's `createdAt`, the database clock**, never the driver's. Two reports of one turn compare by `seq`.

#### 4.4 Dispatch and revive (`packages/db/src/dispatch.ts`, `packages/core/src/dispatch.ts`)

`dispatchTurn` starts `runTurn` under the key `runTurn:<turn>:<generation>` and records `turn.dispatched`. `reviveTurn` reads the last run's status and dispatches the next generation when the run is over and the turn is not. It is safe to call at any time.

A dead function is replaced in one of three ways:

- **The workflow goes on.** A slice whose function died counts as failed. The run starts its next attempt after a backoff, up to 6 times (`RETRY.runTurn`).
- **The reactor revives.** A run that ended without ending its turn gets a new generation, up to 4 revivals.
- **A person presses Resume** on the job page, which calls `reviveTurn`.

A cancelled run starts no further slice. The slice it is in goes on to its end, so a revived run can overlap it for some minutes. That is the zombie case of §7.

A run keeps the deployment that started it, so a deploy in the middle of a turn changes nothing for that turn.

#### 4.4a Failures and the last attempt (`packages/pipeline/src/failure.ts`)

A step that throws is classified once:

| Failure | From | `runTurn` | `openPr` |
|---|---|---|---|
| `transient` | the sandbox API's 408, 429 and 5xx, a sandbox that was stopping; GitHub's 403, 409, 422, 429 and 5xx; a timeout, a dropped connection, anything unknown | rethrow, so the run's next attempt tries again; on the last attempt, give up as below | rethrow; on the last attempt, record `pr.failed open_failed`, then rethrow |
| `repeatable` | another 4xx of the sandbox API; GitHub's 400, 401 and 404; a step's own `Refused` | give up at once | record `pr.failed open_failed` and return |
| `gone` | the sandbox does not exist any more | `failed_sandbox` for a step with a sandbox, else as `transient` | as `repeatable` |

Giving up, per step: every step before `follow` ends the turn `failed_start`. `follow` ends it `failed_lost`. `dispatch_pr` records `pr.failed open_failed`, but only when starting `openPr` threw: once it started, a retry finds the same run by its key. `end_turn` always rethrows, since recording the end is what failed.

**The attempt number** comes from the workflow (`RunProgress` in `packages/core/src/task-run.ts`). Attempt `n` is the last when `n > maxRetries`. A new slice is not a new attempt.

**Transport is not a result.** `host.start` returns only what the driver printed. A failed exec never becomes `not_started`, and never reaps a live driver.

**Reviving a PR.** `revivePr(turn)` starts `openPr` again for a turn that ended `done` and has no open PR, once its last `openPr` run is over. Generation 1 is `runTurn`'s own, so a revival takes at least generation 2, under `openPr:<turn>:<g>`. It refuses a turn whose last report is `waiting`, and one whose latest `pr.failed` has a reason a retry cannot fix (`PR_FAILURE_RETRIABLE`).

#### 4.5 Projections

`attempts` and `turns` fold these facts, and `db:rebuild` replays them ([architecture §4](architecture.md#4-data-model)). The `turns` projection throws on a transition that `canTurnTransition` refuses, which aborts the transaction. Every lifecycle append is fenced, so a refusal means a bug, not a race. There is no log offset column: the cursor is `turnHead`.

### 5. Live delivery

**NOTIFY.** The channel is `events` and the payload is the job id. `insertEvents` notifies once per job among the rows it inserted, in the same transaction, so a rolled-back batch notifies nobody. A notify carries no content. It only wakes readers.

**The hub** (`apps/web/src/live/hub.ts`) keeps one `LISTEN` connection per function instance, on the direct Neon address, outside the pool. It reconnects after an error, and a reconnect wakes every subscriber.

**The stream** (`GET /api/jobs/[id]/stream`):

| Aspect | Rule |
|---|---|
| Auth | An admission check first. The proxy already gates the route; the route repeats the check |
| Cursor | the `Last-Event-ID` header, else `?after=`, as `<tx>-<seq>`. An invalid cursor gets a 400. With neither, the job's start |
| Frames | per event: `id: <tx>-<seq>` and `data: <FeedEvent JSON>`. A keepalive comment every 15 s |
| Loop | read from the cursor, write, advance. A full page reads again at once. Otherwise wait for the hub or a 5 s poll. **When a read right after a wake returns nothing, read again at 250, 500 and 1,000 ms**, because rows stay hidden while an older transaction is open |
| Catch-up | the loop's first read. There is no replay mode |
| End | after 12 minutes (`LIVE_STREAM_MS`), before the function's limit, or when the browser goes. `EventSource` connects again with its last id |

`readJobFeed` parses each row at the storage boundary. A row this build cannot read becomes a `feed.unreadable` notice in its place, so the page keeps working and the cursor moves past it. The client folds events with `foldFeed` in `apps/web/src/live/timeline.ts` and drops any event whose cursor is not greater than the last one it holds.

### 6. The hand-off to `openPr`

**When.** After every turn that ends `done`, unless its last report is `waiting`: a turn that asked a question opens no PR. A `pr.requested` is not needed; it only gives the title, the body and the screenshots. It is not dispatched on the `pr.requested` line itself, because the agent often keeps working after asking.

**What.** The input is ids only. `openPr` reads everything else from facts (`loadPrHandoff` in `packages/db/src/pr.ts`), so nothing the agent wrote decides the repo, the branch or the base.

`openPr` is idempotent without a table:

1. If the turn has `pr.opened`, return.
2. `host.changes(turn, base, limits)` collects the change set as `runner`, over a git directory that root owns, so no hook or filter the agent configured runs.
3. An empty set, or one the factory refuses (over the limits, files under `.github`, a secret, an invalid recipe), records `pr.failed` with the reason and moves the job to `waiting`.
4. When the request claimed screenshots, `host.screenshots` reads them, and the store inspects them ([architecture §5.9](architecture.md)).
5. Write the commit with the Git Data API. `pr.pushing` records the new head before the branch moves, so a run that dies after the push still owns it. Then open the PR, or find it by its branch.
6. Record `pr.opened` and move the job to `pr`.

The GitHub App's write token exists in the pipeline only. The sandbox never holds one, and the driver cannot ask for one.

### 7. Kill matrix

**Crash points of `runTurn`.** They are named in `packages/pipeline/src/turn/crash.ts`. Production uses a no-op. The tests throw at each one, end the slice, and check that the job converges on the events of a clean run (`packages/pipeline/src/turn/run-turn-kill-matrix.test.ts`). A live check passes `crashAt: "<point>[@seq<N>]"` to the `smokeTurn` operator task, and the one run it dispatches kills its own function there. `parseSelfKill` accepts only the points that a run reaches once, since a retry would die again at any other.

| Point | State left behind | What the next slice does | Invariant |
|---|---|---|---|
| `after-reserve` | `sandbox.reserved` | `attach_sandbox`: finds nothing by name, creates | 1 sandbox |
| `after-create` | a sandbox, no `sandbox.attached` | finds it by name, adopts it | 1 sandbox, none leaked |
| `after-attach` | attached | `prepare_workspace` | |
| `after-prepare` | a checkout, no fact | reuses it, records `base_sha` | the base is unchanged |
| `after-setup-launch` | setup running or done, detached | launches again, which starts nothing, then waits for the same exit code | setup ends once |
| `after-setup` | setup's exit code, no fact | reads the same code and records it | one `workspace.set_up` |
| `after-refresh-fetch` | `main` fetched, no fact | fetches again, records | one `base.refreshed` |
| `after-input` | `input.json`, turn pending | uploads the input again, then `turn.started` | |
| `after-turn-started` | running, no driver | `follow`: `host.start` spawns it | 1 driver |
| `after-driver-start` | the driver runs, nothing stored | `start` answers `running`, then follows from 0 | every line once |
| `ingest-before-commit` | lines read, transaction rolled back | reads the same lines again | inserted once |
| `ingest-after-commit` | the head advanced | follows from the new head | no duplicates |
| `after-finished-ingested` | `driver.finished` stored, no `turn.ended` | `end_turn` | one `turn.ended` |
| `after-turn-ended` | ended, no PR run | `dispatch_pr` | |
| `after-pr-start` | `openPr` started, no `pr.dispatched` | the same key returns the same run | 1 `openPr` run |

`openPr` has its own points, `PR_CRASH_POINTS` in `packages/pipeline/src/pr/open-pr.ts`. Each converges on one commit, one PR and one `pr.opened`.

**Two runs at once** (a zombie and its retry, or two revivals):

- Lifecycle facts are fenced by the attempt stream's version.
- Two sandboxes are settled by the fenced `sandbox.attached`; the loser terminates its own.
- The driver's claim is `link(2)`.
- Lines are keyed by `seq`, and effects run only for inserted rows.
- `turn.ended` and `pr.dispatched` are keyed.

A zombie only wastes compute until its slice ends.

**Everything else:**

| Failure | What happens |
|---|---|
| The driver is killed or runs out of memory | The follower finds a dead owner, prints every complete line and exits `lost`. The run reaps the agent and records `failed_lost`. The job fails |
| The agent crashes | `driver.finished agent_exited` → `failed_agent` |
| The driver hangs | the deadline catches it: a stop, one more follow, then a reap → `stopped_deadline` |
| An exec drops, or a follower is killed | back off and reattach from the stored head |
| The function dies | the workflow counts a failed slice and starts the next attempt. The driver works on meanwhile |
| The whole run ends or is cancelled, and nothing follows the turn | the driver works on in the sandbox. The reactor or a person revives the turn, and the new run stores every line from the head |
| The sandbox stops in the middle of a turn | every process ends with it. The next exec starts it again, the driver reads as dead, and the turn ends `failed_lost`. The checkout and the session's files are still there for a retry |
| The sandbox is deleted | `failed_sandbox`, with no retry |
| A deploy in the middle of a turn | the run goes on with the code it started with |
| Postgres is down during ingest | the transaction fails and the run retries. The driver is not affected |
| A line has a broken envelope | `failed_protocol`, visibly, never an endless retry |
| A line has an unknown type or a bad payload | stored as `line.rejected`; the turn goes on |
| A stored row no longer parses in this build | the feed shows a notice and reads on |
| The `LISTEN` connection drops | the 5 s poll delivers, and the reconnect wakes everyone |
| The browser disconnects or reloads, or a stream reaches its 12 minutes | `EventSource` sends its last id and the server goes on after it |

## Tradeoffs accepted

- The turn stream's version must equal the driver's `seq`, which holds because `appendTurnLines` is its only writer. In exchange a gap is a `VersionConflict`, and nobody can let the cursor drift.
- Every reattach scans `events.jsonl` for newlines from the start. In exchange no byte offset is stored anywhere.
- Messages come in parts (at most 1 s or 4,000 characters) instead of tokens. In exchange there is one kind of line and one channel, and the timeline moves in steps of about 1 s.
- A dead driver fails its turn instead of being restarted, so a log never holds two sequences.
- A stop ends every process, so a sandbox that stops in the middle of a turn loses that turn. The factory therefore never stops one that a live turn uses.
- A Unix socket sits between the report server and the driver. In exchange the log has one writer, and the tool's answer ("Recorded as event 41.") is true.
- A refused stage report shows only on the timeline (`job.stage_refused`), not in the agent's tool answer. A check in the sandbox would copy the transition table there.
- A driver that hangs while alive is caught only by the deadline. There is no heartbeat.
- Things that look like oversights but are not:
  - `turn.started` is recorded *before* the driver can start.
  - `pr.dispatched` comes *after* the start, because the key makes the start repeatable and the fact holds the run id.
  - `append` accepts a stale `expectedVersion` when the key already exists. That makes a re-ingest a no-op.

## History

The design was written for Phase 1 and proven there with live kills. Its alternatives, test plan and deviations are in git, in the version of this file at commit `7e05114`. The live results are in [spike 02](archive/spikes/02-live-results.md).
