import { JobId } from "@factory/core";
import { layoutOf } from "./jobs-prefs";

export type JobsLayout = "list" | "board";

/** Where /jobs is: which layout, and which job the side panel holds. Both live in the query so a link or a reload lands in the same place. */
export interface JobsLocation {
  layout: JobsLayout;
  job: JobId | null;
}

type Search = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** The URL's `view` wins; `remembered` only answers when the URL names no layout. */
export function jobsLocationOf(search: Search, remembered: JobsLayout | null = null): JobsLocation {
  const job = JobId.safeParse(first(search.job));
  return { layout: layoutOf(first(search.view)) ?? remembered ?? "list", job: job.success ? job.data : null };
}

/** The /jobs URL with `change` applied to `current`; a closed panel leaves its parameter out, and a layout is always named so a remembered one cannot override the switch. */
export function jobsHref(current: URLSearchParams, change: { layout?: JobsLayout; job?: string | null }): string {
  const params = new URLSearchParams(current);
  if (change.layout !== undefined) {
    params.set("view", change.layout);
    params.delete("after");
  }
  if (change.job !== undefined) {
    if (change.job === null) params.delete("job");
    else params.set("job", change.job);
  }
  const query = params.toString();
  return query ? `/jobs?${query}` : "/jobs";
}
