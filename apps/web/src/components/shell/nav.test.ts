import { describe, expect, test } from "@factory/testing/test";
import { activeHref, navFor } from "./nav";

const hrefs = (groups: ReturnType<typeof navFor>) => groups.flatMap((group) => group.items.map((item) => item.href));

describe("navFor", () => {
  test("the owner sees Repositories, Settings and, while setup is open, Setup", () => {
    expect(hrefs(navFor("owner", false))).toEqual(["/", "/inbox", "/jobs", "/activity", "/spend", "/health", "/repos", "/settings", "/setup"]);
  });

  test("Setup leaves the nav once every required step is done", () => {
    expect(hrefs(navFor("owner", true))).toEqual(["/", "/inbox", "/jobs", "/activity", "/spend", "/health", "/repos", "/settings"]);
  });

  test("a member sees no owner-only item", () => {
    for (const setupDone of [false, true]) {
      expect(hrefs(navFor("member", setupDone))).toEqual(["/", "/inbox", "/jobs", "/activity", "/spend", "/health"]);
      expect(navFor("member", setupDone).map((group) => group.label)).toEqual(["Work", "Insight"]);
    }
  });
});

describe("activeHref", () => {
  const owner = navFor("owner", false);

  test.each([
    ["/", "/"],
    ["/inbox", "/inbox"],
    ["/jobs", "/jobs"],
    ["/jobs/job_123", "/jobs"],
    ["/settings", "/settings"],
    ["/settings/harnesses", "/settings"],
    ["/settings/account", "/settings"],
    ["/setup", "/setup"],
    ["/setup/linear", "/setup"],
    ["/setup/github-app", "/setup"],
  ])("%s lights %s", (pathname, href) => {
    expect(activeHref(owner, pathname)).toBe(href);
  });

  test("once Setup leaves the nav, its pages light Settings, which links to the optional steps", () => {
    const done = navFor("owner", true);
    expect(activeHref(done, "/setup")).toBe("/settings");
    expect(activeHref(done, "/setup/slack")).toBe("/settings");
    expect(activeHref(done, "/setupx")).toBeNull();
  });

  test("Home lights only on /, and a path with a shared prefix lights nothing", () => {
    expect(activeHref(owner, "/settingsx")).toBeNull();
    expect(activeHref(owner, "/jobsx")).toBeNull();
  });

  test("a member on an owner page lights nothing", () => {
    expect(activeHref(navFor("member", false), "/settings")).toBeNull();
    expect(activeHref(navFor("member", false), "/settings/account")).toBeNull();
  });
});
