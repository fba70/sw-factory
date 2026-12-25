# Command palette and shortcut sheet

Anyone signed in presses ⌘K (Ctrl+K off a Mac), or chooses `Search` under the brand in the sidebar, to open the command palette. It searches three groups: the jobs on the live board feed (title, key or repository, each with its stage dot), every page the sidebar would show this person plus the settings sections they may open, and a few actions (New job, Dark or Light mode, Collapse or Expand sidebar, Keyboard shortcuts, Sign out). With an empty query the five most recently moved jobs come first. Pressing `?` outside a text field opens the shortcut sheet, which lists every shortcut the dashboard handles today. The palette lives in `apps/web/src/components/palette/`, mounted by `AppShell`. The groups and their ranking are pure functions in `items.ts` and `rank.ts`, and the shortcut list is the `SHORTCUTS` table in `shortcuts.ts`.

## Sub-features

- `palette-open` opens on ⌘K or Ctrl+K from anywhere, including inside a text field, and from the sidebar's `Search` button, also in the mobile navigation sheet. A key pressed while another dialog or menu has focus is left to that layer. Local.
- `palette-jobs` lists the board's jobs, most recently moved first, and finds one by part of its title, its key or its repository. Enter or a click opens `/jobs/<id>`. Local, once a job exists.
- `palette-go-to` lists the sidebar's pages and the settings sections, filtered by the same permissions as the sidebar: a member sees no Repositories, Settings, Setup, Harnesses, Members or Integrations, but does see Account. Local for the owner. The member list is covered by `items.test.ts`.
- `palette-actions`: New job goes to `/` and focuses the task box; Dark or Light mode switches the theme; Collapse or Expand sidebar toggles the rail (desktop only); Keyboard shortcuts opens the sheet; Sign out signs out. Local.
- `shortcut-sheet` opens on `?` outside a text field, dialog or menu, and lists the shortcuts in `SHORTCUTS`, with ⌘ on a Mac and Ctrl elsewhere. Local.

## How to get to it (user POV)

- Press ⌘K anywhere in the dashboard, or choose `Search` at the top of the sidebar.
- Type part of a job title and press Enter.
- Press `?` on any page, outside a text field, to see the shortcuts.

## Driving it with Playwright

Preconditions: baseline from the README, plus at least one job (`checks/setup.ts` files one, and later `seed.ts` or `checks/new-job.ts`). `node --import tsx .claude/skills/verify/checks/palette.ts` runs every local sub-feature except Sign out and the member list, and captures light, dark and 390 px screenshots.

- **Open.** `page.keyboard.press("ControlOrMeta+k")`, or `getByRole("complementary", { name: "Sidebar" }).getByRole("button", { name: "Search" })`. Below `md`, open `Open navigation` first and use the `Search` button in that dialog.
- **Palette.** `getByRole("dialog", { name: "Command palette" })` holds `getByRole("combobox", { name: "Search pages, jobs and actions" })`. Each result is an `option`. A job option's name is `<title>, <key>, <stage label>`, a settings section's is `Settings: <section>`, and the rest are their labels. Group labels carry `data-slot="command-group-label"`. No match shows `Nothing matches "<query>".`
- **Sheet.** `page.keyboard.press("?")` with focus outside a field, then `getByRole("dialog", { name: "Keyboard shortcuts" })`. Each key combination is an `img` named in words, such as `Command K` or `Control K`.
- **Database.** Nothing to read. The palette only navigates and runs actions that have their own checks.

## Gotchas

- Click the page body before pressing `?` if focus may still be in a field. `?` typed into a field is text, by design.
- New job focuses `textarea[name=task]`. Home renders that box only when a repository is enabled; without one, the action just lands on home.
- The sheet lists only shortcuts that have a key handler. A change that adds or removes a handler updates `SHORTCUTS` in the same change.
- Collapse sidebar changes the rail only at `md` and up. On a phone it still flips the stored state the desktop rail reads.
