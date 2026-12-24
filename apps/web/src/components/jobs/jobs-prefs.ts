import type { JobsLayout } from "./jobs-url";

export const JOBS_LAYOUT_COOKIE = "jobs_layout";
export const BOARD_EMPTY_COOKIE = "board_empty_stages";

export const layoutOf = (value: string | undefined): JobsLayout | null => (value === "list" || value === "board" ? value : null);

export const showEmptyOf = (value: string | undefined): boolean => value === "shown";

export function writePref(name: string, value: string): void {
  document.cookie = `${name}=${value}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
}
