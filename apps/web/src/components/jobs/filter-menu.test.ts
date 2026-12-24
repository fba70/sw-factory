import { describe, expect, test } from "@factory/testing/test";
import { jobsViewOf } from "../../list-query";
import { appliedFilterPills, appliedFilters } from "./filter-menu";
import { filterQuery } from "./filter-popover";

const NOW = new Date("2026-12-14T12:00:00Z");
const appliedOn = (search: Record<string, string>, layout: "list" | "board" = "list") => appliedFilters(jobsViewOf(search, NOW).readParams, layout);

describe("the filter menu's applied count", () => {
  test("a custom period with both days counts once", () => {
    expect(appliedOn({ period: "custom", from: "2026-12-01", to: "2026-12-10" })).toEqual(["period"]);
  });

  test("a custom period missing a day applies nothing, so it does not count", () => {
    expect(appliedOn({ period: "custom", from: "2026-12-01" })).toEqual([]);
    expect(appliedOn({ period: "custom", to: "2026-12-10" })).toEqual([]);
    expect(appliedOn({ period: "custom" })).toEqual([]);
    expect(jobsViewOf({ period: "custom", from: "2026-12-01" }, NOW).filter.activity).toBeNull();
  });

  test("a preset period and the other list filters count", () => {
    expect(appliedOn({ period: "7d", repo: "acme/web", stage: "active" }).sort()).toEqual(["period", "repo", "stage"]);
  });

  test("the board counts only its own filters", () => {
    expect(appliedOn({ repo: "acme/web", period: "7d", source: "github" }, "board")).toEqual(["repo"]);
  });
});

describe("the applied filter pills", () => {
  test("one pill per filter, each linking to the URL without it, a custom period as one pill", () => {
    const read = jobsViewOf({ stage: "failed", source: "dashboard", period: "custom", from: "2026-12-10", to: "2026-12-01" }, NOW).readParams;
    expect(appliedFilterPills(read, "list").map((p) => [p.label, p.value, p.href])).toEqual([
      ["Stage", "Failed", "/jobs?source=dashboard&period=custom&from=2026-12-01&to=2026-12-10&view=list"],
      ["Source", "Dashboard", "/jobs?stage=failed&period=custom&from=2026-12-01&to=2026-12-10&view=list"],
      ["Period", "2026-12-01 to 2026-12-10", "/jobs?stage=failed&source=dashboard&view=list"],
    ]);
  });

  test("Apply leaves out blank fields, and the days unless the period is custom", () => {
    const form = (entries: [string, string][]) => {
      const data = new FormData();
      for (const [k, v] of entries) data.append(k, v);
      return data;
    };
    expect(filterQuery(form([["stage", "failed"], ["repo", ""], ["source", "dashboard"], ["period", ""], ["from", "2026-12-01"], ["to", ""]])).toString()).toBe("stage=failed&source=dashboard");
    expect(filterQuery(form([["period", "custom"], ["from", "2026-12-01"], ["to", "2026-12-05"]])).toString()).toBe("period=custom&from=2026-12-01&to=2026-12-05");
  });
});
