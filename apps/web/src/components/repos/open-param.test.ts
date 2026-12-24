import { describe, expect, test } from "@factory/testing/test";
import { isOpenIn, openReposOf, withRepoOpen } from "./open-param";

const params = (query: string) => new URLSearchParams(query);

describe("openReposOf", () => {
  test("an explicit open list wins over the fallback", () => {
    expect(openReposOf(params("open=acme/a&open=acme/b"), ["acme/c"])).toEqual(["acme/a", "acme/b"]);
  });

  test("an empty open= means every card is closed", () => {
    expect(openReposOf(params("open="), ["acme/c"])).toEqual([]);
  });

  test("without open the fallback decides", () => {
    expect(openReposOf(params("result=enabled&repo=acme/a"), ["acme/a"])).toEqual(["acme/a"]);
  });
});

describe("withRepoOpen", () => {
  test("opening adds the repository to an explicit list and keeps other params", () => {
    const next = withRepoOpen(params("result=enabled&repo=acme/a"), ["acme/a"], "acme/b", true);
    expect(next.getAll("open")).toEqual(["acme/a", "acme/b"]);
    expect(next.get("result")).toBe("enabled");
  });

  test("closing the last card leaves an empty open= so a reload stays closed", () => {
    const next = withRepoOpen(params("open=acme/a"), [], "ACME/A", false);
    expect(next.toString()).toBe("open=");
    expect(openReposOf(next, ["acme/a"])).toEqual([]);
  });

  test("matching ignores case", () => {
    expect(isOpenIn(["Acme/Web"], "acme/web")).toBe(true);
  });
});
