import { HARNESS_IDS, HARNESSES, harnessLabel, modelLabel, PERIOD_PRESETS, SOURCES, STAGE_GROUPS, type StageGroup } from "@factory/core";
import { FilterSelect, PeriodFields } from "@/components/list-filters";
import { Button } from "@/components/ui/button";
import { NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import type { PeriodChoice } from "../../list-query";
import { XIcon } from "lucide-react";
import { FilterForm, FilterPopover } from "./filter-popover";
import { jobsHref, type JobsLocation } from "./jobs-url";
import { JobsLink, OpenJobField } from "./keep-job";

/** Filters the board has no field for. Its form carries them along, so Apply and Clear on the board keep them for the list. */
const LIST_ONLY = ["stage", "source", "period", "from", "to"] as const;
const BOARD = ["repo", "harness", "model"] as const;

const SOURCE_LABEL: Record<(typeof SOURCES)[number], string> = { dashboard: "Dashboard", github: "GitHub", linear: "Linear", slack: "Slack", onboarding: "Onboarding" };

const PERIOD_KEYS = ["period", "from", "to"];

/** One removable pill per filter on screen: what it narrows to, and the URL without it. */
export interface AppliedFilter {
  key: string;
  label: string;
  value: string;
  href: string;
}

export function appliedFilterPills(read: URLSearchParams, layout: JobsLocation["layout"]): AppliedFilter[] {
  const value = (key: string) => read.get(key);
  const without = (keys: readonly string[]) => {
    const params = new URLSearchParams(read);
    for (const key of [...keys, "after"]) params.delete(key);
    return jobsHref(params, { layout });
  };
  const labelOf = (key: string): [string, string] | null => {
    const v = value(key);
    if (v === null) return null;
    switch (key) {
      case "stage":
        return ["Stage", STAGE_GROUPS[v as StageGroup].label];
      case "repo":
        return ["Repository", v];
      case "harness":
        return ["Harness", harnessLabel(v)];
      case "model":
        return ["Model", v === "default" ? "Default model" : modelLabel(v)];
      case "source":
        return ["Source", SOURCE_LABEL[v as (typeof SOURCES)[number]]];
      case "period": {
        if (v !== "custom") return ["Period", PERIOD_PRESETS[v as keyof typeof PERIOD_PRESETS].label];
        const [from, to] = [value("from"), value("to")];
        return from && to ? ["Period", `${from} to ${to}`] : null;
      }
      default:
        return null;
    }
  };
  return appliedFilters(read, layout).flatMap((key) => {
    const label = labelOf(key);
    return label ? [{ key, label: label[0], value: label[1], href: without(key === "period" ? PERIOD_KEYS : [key]) }] : [];
  });
}

/** The header's crumb after Jobs: what the filters on screen narrow the jobs to, or All. */
export function filterScope(read: URLSearchParams, layout: JobsLocation["layout"]): string {
  const pills = appliedFilterPills(read, layout);
  return pills.length > 0 ? pills.map((pill) => pill.value).join(" · ") : "All";
}

/** The applied filters as pills above the jobs, each with an x that drops it, and Clear for all of them. */
export function AppliedFilters({ read, layout }: { read: URLSearchParams; layout: JobsLocation["layout"] }) {
  const pills = appliedFilterPills(read, layout);
  if (pills.length === 0) return null;
  const kept = layout === "list" ? new URLSearchParams() : new URLSearchParams([...read].filter(([key]) => (LIST_ONLY as readonly string[]).includes(key)));
  return (
    <div aria-label="Applied filters" role="group" className="flex min-h-10 flex-wrap items-center gap-1.5 border-b px-4 py-1.5 md:px-5">
      {pills.map((pill) => (
        <span key={pill.key} data-filter={pill.key} className="inline-flex h-7 max-w-full items-center gap-1 rounded-full border bg-card ps-2.5 pe-0.5 text-xs">
          <span className="text-muted-foreground">{pill.label}</span>
          <span className="min-w-0 truncate font-medium">{pill.value}</span>
          <JobsLink href={pill.href} aria-label={`Remove the ${pill.label.toLowerCase()} filter`} className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <XIcon className="size-3" />
          </JobsLink>
        </span>
      ))}
      {pills.length > 1 ? (
        <Button variant="ghost" size="sm" className="text-muted-foreground" render={<JobsLink href={jobsHref(kept, { layout })} />}>
          Clear all
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The filters the page applies, one entry each. A custom period applies only with both days, as in `jobsViewOf`, and its
 * from and to count as part of it.
 */
export function appliedFilters(read: URLSearchParams, layout: JobsLocation["layout"]): string[] {
  if (layout !== "list") return BOARD.filter((key) => read.has(key));
  const customApplies = read.has("from") && read.has("to");
  return [...read.keys()].filter((key) => key !== "from" && key !== "to" && !(key === "period" && read.get(key) === "custom" && !customApplies));
}

/**
 * The header's funnel opens a plain GET form, so the filters live in the URL. The board's cards carry no source or claim
 * time, so the board filters on repository, agent and model only.
 */
export function FilterMenu({ location, read, choice, repos }: { location: JobsLocation; read: URLSearchParams; choice: PeriodChoice; repos: readonly string[] }) {
  const value = (key: string) => read.get(key) ?? "";
  const list = location.layout === "list";
  const kept = list ? [] : LIST_ONLY.flatMap((key) => (read.has(key) ? [[key, value(key)]] : []));
  const applied = appliedFilters(read, location.layout);
  return (
    <FilterPopover active={applied.length}>
      <FilterForm action="/jobs">
        <input type="hidden" name="view" value={location.layout} />
        {kept.map(([key, held]) => (
          <input key={key} type="hidden" name={key} value={held} />
        ))}
        <OpenJobField />
        {list ? (
          <FilterSelect name="stage" label="Stage" value={value("stage")} inline>
            <NativeSelectOption value="">Any stage</NativeSelectOption>
            {Object.entries(STAGE_GROUPS).map(([id, { label }]) => (
              <NativeSelectOption key={id} value={id}>
                {label}
              </NativeSelectOption>
            ))}
          </FilterSelect>
        ) : null}
        <FilterSelect name="repo" label="Repository" value={value("repo")} inline>
          <NativeSelectOption value="">Any repository</NativeSelectOption>
          {repos.map((repo) => (
            <NativeSelectOption key={repo} value={repo}>
              {repo}
            </NativeSelectOption>
          ))}
        </FilterSelect>
        <FilterSelect name="harness" label="Harness" value={value("harness")} inline>
          <NativeSelectOption value="">Any harness</NativeSelectOption>
          {HARNESS_IDS.map((id) => (
            <NativeSelectOption key={id} value={id}>
              {HARNESSES[id].label}
            </NativeSelectOption>
          ))}
        </FilterSelect>
        <FilterSelect name="model" label="Model" value={value("model")} inline>
          <NativeSelectOption value="">Any model</NativeSelectOption>
          <NativeSelectOption value="default">The harness&apos;s default</NativeSelectOption>
          {HARNESS_IDS.filter((id) => HARNESSES[id].models.length > 0).map((id) => (
            <NativeSelectOptGroup key={id} label={HARNESSES[id].label}>
              {HARNESSES[id].models.map((model) => (
                <NativeSelectOption key={model.id} value={model.id}>
                  {model.label}
                </NativeSelectOption>
              ))}
            </NativeSelectOptGroup>
          ))}
        </FilterSelect>
        {list ? (
          <>
            <FilterSelect name="source" label="Source" value={value("source")} inline>
              <NativeSelectOption value="">Any source</NativeSelectOption>
              {SOURCES.map((source) => (
                <NativeSelectOption key={source} value={source}>
                  {SOURCE_LABEL[source]}
                </NativeSelectOption>
              ))}
            </FilterSelect>
            <PeriodFields choice={choice} from={read.get("from") ?? undefined} to={read.get("to") ?? undefined} all="Any time" inline />
          </>
        ) : (
          <p className="text-muted-foreground text-xs">Stage, source and period filter the list only.</p>
        )}
        <div className="-mx-4 mt-2 -mb-4 flex items-center justify-end gap-1 border-t px-4 py-2.5">
          {applied.length > 0 ? (
            <Button variant="ghost" size="sm" render={<JobsLink href={jobsHref(new URLSearchParams(kept), { layout: location.layout })} />}>
              Clear
            </Button>
          ) : null}
          <Button type="submit" size="sm">
            Apply
          </Button>
        </div>
      </FilterForm>
    </FilterPopover>
  );
}
