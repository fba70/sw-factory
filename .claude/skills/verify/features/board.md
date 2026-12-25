# Board

The board is the `Board` layout of `/jobs` (`/jobs?view=board`). It shows every job on the board feed as a card in its stage column and moves cards live as stages change, without a reload. The layout copies devl's hairline-shell board: equal columns split by hairlines, each with an unfilled `h-8` header, and each scrolls on its own. Only the stages that hold a job get a column. Opening a card opens the job in the side panel ([Jobs list](./jobs-list.md) describes the panel and the keys).

## Sub-features

- `board-columns` shows a region per stage that holds a job, out of `Queued`, `Triage`, `Investigating`, `Implementing`, `Verifying`, `PR · CI`, `Needs you` and `Merged`. Its header has the stage icon, name and count. The empty stages fold into one control after the last column, `<n> empty stages`, whose title lists them; it shows them as columns reading `No jobs`, and `Hide empty stages` folds them again. With no job at all the board says `No jobs on the board` and keeps the control. J/K walk the cards, and H/L or Left/Right step to the nearest column with a card, keeping the row (or its last row). A Queued card whose turn is already running reads `Starting`. Local.
- `board-card` has three lines, as devl's card: the key (and `Attempt <n>` after the first) with the agent and model at the right (`Claude Code · Opus 5.5`, or `Claude Code · Default` on the harness default, worded by `harnessLine` like the job page header); the title; and one meta line with the status as a colour dot and label, the checks mark, the PR link, the model spend and compute estimate ([Spend](./spend.md)) and the time in this stage. The repository is in the side panel. The status is a short label, never a sentence: `Question`, `Review`, `Failed`, `CI failed · <names>`, `Working` and the like, from `statusOf` in `apps/web/src/components/jobs/job-status.ts`, or `Taken over by <name>`. A plain click opens the side panel; the card's link still points at `/jobs/<encoded id>`, so a middle or modified click opens the job page. The panel's job gets a blue ring. A press scales the card to 98 %. Local.
- `board-evidence` shows the recipe's checks as a mark on the card's meta line: a checklist icon, `k/n`, and the full line as its title and accessible name (`Verified at <sha> · n/n checks`, `Checks failed at <sha> · k/n checks`, `Checks did not run at <sha>`, or `Not verified at head` when the PR moved on). It sits apart from the status line, so a question does not hide it. Local through `checks/recipe-checks.ts`, which starts the checks by hand, since no PR opens locally.
- `board-filters` keeps `Repository`, `Harness` and `Model` from the `Filter` menu and applies them to the cards. `The harness's default` matches a job with no model. The cards carry no source or claim time, so those filters, and `Stage`, show only in the list. Local.
- `board-live` moves a card between columns as the agent reports stages. Local.
- `board-waiting` puts a job with an open question, or an interrupted job, in `Needs you`. A failed card gives its reason (`Stopped`). Local.
- `board-failed` adds a `Failed` region once a job has failed, and puts the job there. Local, after a stop.
- `board-archived` drops a merged or failed job once the retention task archives it, unless it still has an inbox item. The job page then shows `The job was archived and left the board.`, and after the prune only a summary card (`Its timeline was deleted on …`) with its turns and spend. Not reachable through the page locally: the local factory has no `reconcile` or `retention` task, so `checks/retention.ts` calls the task function with a future `at` and settles the kept-sandbox wake by hand.

## How to get to it (user POV)

- Click `Jobs` in the sidebar, then `Board` in the `Layout` switch in the header. The switch writes `view=board` to the URL; `List` removes it. Home (`/`) lists the jobs that need the owner and the running ones instead ([Home](./home.md)).

## Driving it with Playwright

Preconditions:

- Baseline from the README.

- **Columns.** `getByRole("region", { name: "Board" })` holds one region per stage that holds a job. Click `<n> empty stages` to add the others. On an empty database the board reads `No jobs on the board` and has no `Board` region.
- **Live move.** Keep `/jobs?view=board` open in one page, and file a job from a second page in the same context. The card appears in `Queued`, then moves to `Implementing` and `Verifying` with no reload. The console logs `[board] <key> → <stage> receive − stage_at = <n> ms` for each move.
- **Card.** `li[data-job="<id>"]` holds `getByRole("link", { name: "Open <title>" })`, which points at `/jobs/<encoded id>`, and the card shows the job key and `Claude Code · Default`. Clicking it adds `job=<id>` to the URL and opens `getByRole("complementary", { name: "Job" })`.
- **Proof.** `db.ts jobs` lists the same stage as the column that holds the card.

## Gotchas

- The live status in the footer band of every dashboard page reads `Connecting` for a moment after a navigation. Wait for `Live` before you count on a live move.
- `PR · CI` and `Merged` stay empty locally, because no PR ever opens.
- The `Failed` region exists only while a failed job is on the board, and the empty-stages control never counts it.
- `/jobs` opens the list by default. Go to `/jobs?view=board` for the cards.
