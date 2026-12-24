export type Platform = "mac" | "other";

/** A key token. `mod` is ⌘ on a Mac and Ctrl elsewhere. `digits` stands for the number keys a list numbers its rows with. */
export type KeyToken = "mod" | "shift" | "enter" | "esc" | "up" | "down" | "left" | "right" | "home" | "end" | "digits" | "/" | "?" | "[" | Letter;
type Letter = "c" | "f" | "h" | "j" | "k" | "l" | "n" | "r" | "s" | "v" | "y";

export interface Shortcut {
  label: string;
  keys: readonly KeyToken[];
  /** Another key that does the same, shown on the same row. */
  or?: readonly KeyToken[];
  /** The word a page footer shows next to the keys, such as `move`. */
  hint?: string;
}

const shortcut = (label: string, keys: readonly KeyToken[], extra: Omit<Shortcut, "label" | "keys"> = {}): Shortcut => ({ label, keys, ...extra });

/**
 * Every shortcut the dashboard handles, by page. Key handlers and footer hints read their keys from here, and the `?`
 * sheet lists it whole, so a key cannot be handled without being listed. Add a row in the same change that adds a handler.
 */
export const KEYS = {
  anywhere: {
    palette: shortcut("Search and run commands", ["mod", "k"]),
    shortcuts: shortcut("Show keyboard shortcuts", ["?"]),
    sidebar: shortcut("Collapse or expand the sidebar", ["["]),
    close: shortcut("Close a dialog or menu", ["esc"]),
  },
  palette: {
    move: shortcut("Move through results", ["up", "down"]),
    open: shortcut("Open the result", ["enter"]),
  },
  home: {
    focus: shortcut("Focus the task box", ["/"], { or: ["c"] }),
    start: shortcut("Start the job", ["enter"]),
    newLine: shortcut("New line in the task", ["shift", "enter"]),
  },
  jobs: {
    move: shortcut("Move through jobs", ["j", "k"], { or: ["up", "down"], hint: "move" }),
    column: shortcut("Move between board columns", ["h", "l"], { or: ["left", "right"], hint: "column" }),
    open: shortcut("Open the job beside the list", ["enter"], { hint: "open" }),
    close: shortcut("Close the job", ["esc"], { hint: "close" }),
    fullScreen: shortcut("Open the job full screen", ["f"], { hint: "full screen" }),
  },
  inbox: {
    move: shortcut("Next or previous item (J is Later)", ["j", "k"], { or: ["up", "down"], hint: "move" }),
    open: shortcut("Open the job", ["enter"], { hint: "open job" }),
    yes: shortcut("Retry, merge or retry the revert", ["y"]),
    no: shortcut("Dismiss the item", ["n"]),
    leave: shortcut("Leave the answer box", ["esc"]),
  },
  activity: {
    move: shortcut("Move through entries", ["j", "k"], { or: ["up", "down"], hint: "move" }),
    open: shortcut("Open the entry's job or page", ["enter"], { hint: "open" }),
  },
  health: {
    pick: shortcut("Pick a check by its number", ["digits"]),
    move: shortcut("Next or previous check", ["j", "k"], { or: ["up", "down"] }),
  },
  builds: {
    inspect: shortcut("Step through the builds", ["left", "right"]),
    ends: shortcut("First or last build", ["home", "end"]),
    leave: shortcut("Stop inspecting", ["esc"]),
  },
  spend: {
    inspect: shortcut("Step through the chart's days", ["left", "right"]),
    ends: shortcut("First or last day", ["home", "end"]),
    leave: shortcut("Stop inspecting", ["esc"]),
  },
  review: {
    files: shortcut("Next or previous file", ["j", "k"]),
    viewed: shortcut("Mark the file viewed", ["v"]),
    split: shortcut("Split or unified view", ["s"]),
    comment: shortcut("Comment on the focused line", ["c"]),
    next: shortcut("Next comment", ["n"]),
    finish: shortcut("Finish your review", ["r"]),
  },
  forms: {
    run: shortcut("Run a takeover command", ["enter"]),
    newLine: shortcut("New line in a takeover command", ["shift", "enter"]),
  },
} as const satisfies Record<string, Record<string, Shortcut>>;

export interface ShortcutGroup {
  title: string;
  shortcuts: readonly Shortcut[];
}

const TITLES: Readonly<Record<keyof typeof KEYS, string>> = {
  anywhere: "Anywhere",
  palette: "Command palette",
  home: "Home",
  jobs: "Jobs and board",
  inbox: "Inbox",
  activity: "Activity",
  health: "Health",
  builds: "Health build chart",
  spend: "Spend chart",
  review: "Job · Diff",
  forms: "Takeover",
};

/** The `?` sheet: every row of `KEYS`, in its order. */
export const SHORTCUTS: readonly ShortcutGroup[] = (Object.keys(KEYS) as (keyof typeof KEYS)[]).map((group) => ({ title: TITLES[group], shortcuts: Object.values(KEYS[group]) }));

const EVENT_KEY: Partial<Record<KeyToken, string>> = { enter: "Enter", esc: "Escape", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", home: "Home", end: "End" };

/**
 * Which of a shortcut's single keys a plain press is, or null. Letters match either case; a press with a modifier never
 * matches. For shortcuts whose keys each act alone, such as J or K, and `digits` for 1 to 9.
 */
export function pressedKey(shortcut: Shortcut, event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean }): KeyToken | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  for (const token of [...shortcut.keys, ...(shortcut.or ?? [])]) {
    if (token === "digits" ? /^[1-9]$/.test(event.key) : (EVENT_KEY[token] ?? token) === (token.length === 1 ? event.key.toLowerCase() : event.key)) return token;
  }
  return null;
}

const SHARED_LABELS = { up: "↑", down: "↓", left: "←", right: "→", home: "Home", end: "End", digits: "1–5", "/": "/", "?": "?", "[": "[" } as const;
const SHARED_SPOKEN = { up: "Up", down: "Down", left: "Left", right: "Right", home: "Home", end: "End", digits: "a number", "/": "Slash", "?": "Question mark", "[": "Left bracket" } as const;

const LABELS: Record<Platform, Partial<Record<KeyToken, string>>> = {
  mac: { ...SHARED_LABELS, mod: "⌘", shift: "⇧", enter: "↵", esc: "Esc" },
  other: { ...SHARED_LABELS, mod: "Ctrl", shift: "Shift", enter: "Enter", esc: "Esc" },
};

const SPOKEN: Record<Platform, Partial<Record<KeyToken, string>>> = {
  mac: { ...SHARED_SPOKEN, mod: "Command", shift: "Shift", enter: "Return", esc: "Escape" },
  other: { ...SHARED_SPOKEN, mod: "Control", shift: "Shift", enter: "Enter", esc: "Escape" },
};

/** A letter shows as its capital. */
export const keyLabel = (key: KeyToken, platform: Platform): string => LABELS[platform][key] ?? key.toUpperCase();

export const spokenKeys = (keys: readonly KeyToken[], platform: Platform): string => keys.map((key) => SPOKEN[platform][key] ?? key.toUpperCase()).join(" ");

export const platformOf = (name: string): Platform => (/mac|iphone|ipad/i.test(name) ? "mac" : "other");

export type LayerKey = "palette" | "shortcuts";

/**
 * ⌘K on a Mac, Ctrl+K elsewhere, opens the palette even from a text field, as in most apps. Ctrl+K on a Mac stays the
 * native delete-to-end-of-line. `?` opens the shortcuts only outside a field, so it can still be typed.
 */
export function layerKeyOf(event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, typing: boolean, platform: Platform = "mac"): LayerKey | null {
  const mod = platform === "mac" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") return "palette";
  if (event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey && !typing) return "shortcuts";
  return null;
}
