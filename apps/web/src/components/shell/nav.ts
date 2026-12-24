import { type Action, can, type Role } from "@factory/core";
import { ActivityIcon, FolderGitIcon, HeartPulseIcon, HouseIcon, InboxIcon, ListChecksIcon, ListIcon, type LucideIcon, ReceiptIcon, SlidersHorizontalIcon } from "lucide-react";

/** The dashboard layout reads this cookie, so the server renders the rail in the state the person left it. */
export const SIDEBAR_COOKIE = "sidebar_state";

/** The id of every page's <main>, where the shell's skip link jumps. */
export const CONTENT_ID = "content";

export type NavBadge = "inbox" | "setup";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  badge?: NavBadge;
  can?: Action;
  untilSetupDone?: true;
  /** Paths it lights when no item's own href covers them, as Settings does for /setup once Setup leaves the nav. */
  fallbackFor?: readonly string[];
}

export interface NavGroup {
  label: string;
  items: readonly NavItem[];
}

export const NAV: readonly NavGroup[] = [
  {
    label: "Work",
    items: [
      { href: "/", label: "Home", icon: HouseIcon },
      { href: "/inbox", label: "Inbox", icon: InboxIcon, badge: "inbox" },
      { href: "/jobs", label: "Jobs", icon: ListIcon },
      { href: "/activity", label: "Activity", icon: ActivityIcon },
    ],
  },
  {
    label: "Insight",
    items: [
      { href: "/spend", label: "Spend", icon: ReceiptIcon },
      { href: "/health", label: "Health", icon: HeartPulseIcon },
    ],
  },
  {
    label: "Configure",
    items: [
      { href: "/repos", label: "Repositories", icon: FolderGitIcon, can: "change_settings" },
      { href: "/settings", label: "Settings", icon: SlidersHorizontalIcon, can: "change_settings", fallbackFor: ["/setup"] },
      { href: "/setup", label: "Setup", icon: ListChecksIcon, badge: "setup", can: "change_settings", untilSetupDone: true },
    ],
  },
];

const shown = (item: NavItem, role: Role, setupDone: boolean) => (item.can === undefined || can(role, item.can)) && !(item.untilSetupDone && setupDone);

export const navFor = (role: Role, setupDone: boolean): NavGroup[] =>
  NAV.map((group) => ({ ...group, items: group.items.filter((item) => shown(item, role, setupDone)) })).filter((group) => group.items.length > 0);

const covers = (href: string, pathname: string) => pathname === href || (href !== "/" && pathname.startsWith(`${href}/`));

/** The longest href that covers the path, so /jobs/<id> lights Jobs and /settings/<section> lights Settings. */
export const activeHref = (groups: readonly NavGroup[], pathname: string): string | null => {
  const items = groups.flatMap((group) => group.items);
  const own = items
    .map((item) => item.href)
    .filter((href) => covers(href, pathname))
    .reduce<string | null>((best, href) => (best === null || href.length > best.length ? href : best), null);
  return own ?? items.find((item) => item.fallbackFor?.some((path) => covers(path, pathname)))?.href ?? null;
};
