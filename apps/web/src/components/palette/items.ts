import { type BoardCard, jobPath, type Role, type Stage } from "@factory/core";
import { KanbanIcon, KeyboardIcon, LogOutIcon, type LucideIcon, MoonIcon, PanelLeftIcon, SquarePenIcon, SunIcon } from "lucide-react";
import { settingsSectionsFor } from "../settings/sections";
import { navFor } from "../shell/nav";
import { rank } from "./rank";

export type PaletteAction = "new-job" | "toggle-theme" | "toggle-sidebar" | "shortcuts" | "sign-out";

export type PaletteItem =
  | { kind: "page"; id: string; label: string; href: string; icon: LucideIcon; parent: string | null }
  | { kind: "job"; id: string; label: string; href: string; jobKey: string; repo: string; stage: Stage }
  | { kind: "action"; id: string; label: string; action: PaletteAction; icon: LucideIcon; keywords: readonly string[] };

export type PaletteGroupLabel = "Jobs" | "Go to" | "Actions";

export interface PaletteGroup {
  label: PaletteGroupLabel;
  items: PaletteItem[];
}

export interface PaletteSources {
  pages: readonly PaletteItem[];
  jobs: readonly PaletteItem[];
  actions: readonly PaletteItem[];
}

const RECENT_JOBS = 5;
const MATCHED_JOBS = 8;

/** The sidebar's items for this person, then the settings sections they may open. The sidebar's Settings item already is General. */
export function goToItems(role: Role, setupDone: boolean): PaletteItem[] {
  const nav = navFor(role, setupDone).flatMap((group) => group.items);
  const navHrefs = new Set(nav.map((item) => item.href));
  const jobs = nav.find((item) => item.href === "/jobs");
  return [
    ...nav.map((item): PaletteItem => ({ kind: "page", id: item.href, label: item.label, href: item.href, icon: item.icon, parent: null })),
    // The board is a main view without its own sidebar item.
    ...(jobs ? [{ kind: "page", id: "/jobs?view=board", label: "Board", href: "/jobs?view=board", icon: KanbanIcon, parent: "Jobs" } satisfies PaletteItem] : []),
    ...settingsSectionsFor(role)
      .filter((section) => !navHrefs.has(section.href))
      .map((section): PaletteItem => ({ kind: "page", id: section.href, label: section.label, href: section.href, icon: section.icon, parent: "Settings" })),
  ];
}

/** Most recently moved first. */
export const jobItems = (cards: readonly BoardCard[]): PaletteItem[] =>
  cards
    .toSorted((a, b) => b.stageAt.getTime() - a.stageAt.getTime())
    .map((card) => ({ kind: "job", id: card.id, label: card.title, href: jobPath(card.id), jobKey: card.key, repo: card.repo, stage: card.stage }));

export const actionItems = ({ dark, collapsed }: { dark: boolean; collapsed: boolean }): PaletteItem[] => [
  { kind: "action", id: "new-job", label: "New job", action: "new-job", icon: SquarePenIcon, keywords: ["create", "task", "composer"] },
  { kind: "action", id: "toggle-theme", label: dark ? "Light mode" : "Dark mode", action: "toggle-theme", icon: dark ? SunIcon : MoonIcon, keywords: ["theme", "appearance"] },
  { kind: "action", id: "toggle-sidebar", label: collapsed ? "Expand sidebar" : "Collapse sidebar", action: "toggle-sidebar", icon: PanelLeftIcon, keywords: ["sidebar", "navigation"] },
  { kind: "action", id: "shortcuts", label: "Keyboard shortcuts", action: "shortcuts", icon: KeyboardIcon, keywords: ["keys", "help"] },
  { kind: "action", id: "sign-out", label: "Sign out", action: "sign-out", icon: LogOutIcon, keywords: ["log out", "logout"] },
];

const fieldsOf = (item: PaletteItem): readonly string[] => {
  switch (item.kind) {
    case "page":
      return item.parent ? [item.label, `${item.parent} ${item.label}`] : [item.label];
    case "job":
      return [item.label, item.jobKey, item.repo];
    case "action":
      return [item.label, ...item.keywords];
  }
};

/**
 * With no query: the most recent jobs, then every page, then every action.
 * With a query: each group keeps its matches best first, and the group with the best match leads.
 */
export function paletteGroups(query: string, { pages, jobs, actions }: PaletteSources): PaletteGroup[] {
  if (query.trim() === "") {
    const groups: PaletteGroup[] = [
      { label: "Jobs", items: jobs.slice(0, RECENT_JOBS) },
      { label: "Go to", items: [...pages] },
      { label: "Actions", items: [...actions] },
    ];
    return groups.filter((group) => group.items.length > 0);
  }
  const ranked = [
    { label: "Go to" as const, hits: rank(query, pages, fieldsOf) },
    { label: "Jobs" as const, hits: rank(query, jobs, fieldsOf).slice(0, MATCHED_JOBS) },
    { label: "Actions" as const, hits: rank(query, actions, fieldsOf) },
  ];
  return ranked
    .filter((group) => group.hits.length > 0)
    .sort((a, b) => (b.hits[0]?.score ?? 0) - (a.hits[0]?.score ?? 0))
    .map((group) => ({ label: group.label, items: group.hits.map((hit) => hit.item) }));
}
