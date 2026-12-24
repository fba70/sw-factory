import { describe, expect, test } from "@factory/testing/test";
import { fuzzyScore, rank } from "./rank";

describe("fuzzyScore", () => {
  test("an empty query matches everything equally", () => {
    expect(fuzzyScore("", "Inbox")).toBe(0);
    expect(fuzzyScore("  ", "Jobs")).toBe(0);
  });

  test("a prefix beats a word start, which beats a substring, which beats a subsequence", () => {
    const prefix = fuzzyScore("log", "Login page crashes");
    const wordStart = fuzzyScore("log", "Fix the login page");
    const substring = fuzzyScore("log", "Add a blog route");
    const subsequence = fuzzyScore("log", "Let our guests in");
    expect(prefix).not.toBeNull();
    expect([prefix, wordStart, substring, subsequence].every((score) => score !== null)).toBe(true);
    expect(prefix!).toBeGreaterThan(wordStart!);
    expect(wordStart!).toBeGreaterThan(substring!);
    expect(substring!).toBeGreaterThan(subsequence!);
  });

  test("it ignores case and matches letters in order across words", () => {
    expect(fuzzyScore("HLTH", "health")).not.toBeNull();
    expect(fuzzyScore("fx lgn", "Fix the login bug")).not.toBeNull();
    expect(fuzzyScore("ngl", "login")).toBeNull();
    expect(fuzzyScore("inboxx", "Inbox")).toBeNull();
  });

  test("letters scattered across a long title do not match, but a tight run later in it does", () => {
    expect(fuzzyScore("spend", "Document rate limiting so paste requests are handled when sending")).toBeNull();
    expect(fuzzyScore("spnd", "Document rate limiting, then cut the spend")).not.toBeNull();
  });
});

describe("rank", () => {
  const items = [
    { name: "Activity", alias: "events" },
    { name: "Inbox", alias: "needs you" },
    { name: "Insight", alias: "" },
  ];
  const fields = (item: (typeof items)[number]) => [item.name, item.alias];

  test("it drops items that do not match and puts the best first", () => {
    expect(rank("in", items, fields).map((hit) => hit.item.name)).toEqual(["Inbox", "Insight"]);
    expect(rank("zzz", items, fields)).toEqual([]);
  });

  test("a later field can carry the match", () => {
    expect(rank("events", items, fields).map((hit) => hit.item.name)).toEqual(["Activity"]);
  });

  test("ties keep the input order", () => {
    expect(rank("", items, fields).map((hit) => hit.item.name)).toEqual(["Activity", "Inbox", "Insight"]);
  });
});
