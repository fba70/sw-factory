import { describe, expect, test } from "@factory/testing/test";
import { repoReader } from "./github";

const REPO = "ski043/marshal-factory-demo";
const apiPull = (number: number, head: string, extra: Record<string, unknown> = {}) => ({ number, title: `PR ${number}`, body: null, state: "closed", merged_at: null, head: { ref: head }, ...extra });

function fakeGitHub(routes: Record<string, unknown>) {
  const seen: { path: string; auth: string | null }[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = `${url.pathname.replace(`/repos/${REPO}`, "")}${url.search}`;
    seen.push({ path, auth: new Headers(init?.headers).get("authorization") });
    if (path in routes) return Response.json(routes[path]);
    return /^\/issues\/\d+\/comments/.test(path) ? Response.json([]) : new Response("Not Found", { status: 404 });
  }) as typeof fetch;
  return { seen, fetchFn };
}

describe("repoReader", () => {
  test("reads PRs per head, their comments, revert PRs and file presence", async () => {
    const revert = apiPull(9, "revert-7", { title: 'Revert "x" (#7)', body: "red\n<!-- factory:revert:mrg_1 -->", merged_at: "2026-01-01T00:00:00Z" });
    const { seen, fetchFn } = fakeGitHub({
      "/pulls?state=all&head=ski043%3Afactory%2Fd-abc&per_page=100&page=1": [apiPull(7, "factory/d-abc", { merged_at: "2026-01-01T00:00:00Z" })],
      "/pulls?state=all&sort=created&direction=desc&per_page=100&page=1": [revert, apiPull(8, "someone/else", { body: "no marker" })],
      "/issues/7/comments?per_page=100&page=1": [{ body: "<!-- factory:job:x -->", user: { login: "marshal-factory[bot]", type: "Bot" } }, { body: null, user: { login: "octocat", type: "User" } }, { body: "ghost", user: null }],
      "/contents/.github/workflows/guard.yml": { type: "file" },
      "": { full_name: REPO },
    });
    const snap = await repoReader(REPO, "ghp_read", fetchFn).read({ heads: ["factory/d-abc"], reverts: true, files: [".github/workflows/guard.yml", "ACCEPTANCE_BREAK_MAIN"] });
    expect(snap.pulls).toEqual([
      { number: 7, title: "PR 7", body: "", head: "factory/d-abc", state: "closed", merged: true },
      { number: 9, title: 'Revert "x" (#7)', body: "red\n<!-- factory:revert:mrg_1 -->", head: "revert-7", state: "closed", merged: true },
    ]);
    expect(snap.comments).toEqual({
      7: [
        { body: "<!-- factory:job:x -->", bot: true },
        { body: "", bot: false },
        { body: "ghost", bot: false },
      ],
    });
    expect(snap.files).toEqual({ ".github/workflows/guard.yml": true, ACCEPTANCE_BREAK_MAIN: false });
    expect(seen.every((s) => s.auth === "Bearer ghp_read")).toBe(true);
  });

  test("follows pages until a short one", async () => {
    const full = Array.from({ length: 100 }, (_, i) => apiPull(i + 1, "factory/d-abc"));
    const { seen, fetchFn } = fakeGitHub({
      "/pulls?state=all&head=ski043%3Afactory%2Fd-abc&per_page=100&page=1": full,
      "/pulls?state=all&head=ski043%3Afactory%2Fd-abc&per_page=100&page=2": [apiPull(101, "factory/d-abc")],
    });
    const snap = await repoReader(REPO, null, fetchFn).read({ heads: ["factory/d-abc"], reverts: false, files: [] });
    expect(snap.pulls).toHaveLength(101);
    expect(seen.filter((s) => s.path.startsWith("/pulls"))).toHaveLength(2);
    expect(seen[0]?.auth).toBeNull();
  });

  test("a repo the token cannot see is an error, not a missing file", async () => {
    const { fetchFn } = fakeGitHub({});
    expect(repoReader(REPO, null, fetchFn).read({ heads: [], reverts: false, files: ["guard.yml"] })).rejects.toThrow("cannot read ski043/marshal-factory-demo: set ACCEPTANCE_GITHUB_TOKEN");
  });

  test("a GitHub error other than a missing file throws", async () => {
    const fetchFn = (async () => new Response("rate limited", { status: 403 })) as unknown as typeof fetch;
    expect(repoReader(REPO, null, fetchFn).read({ heads: ["factory/d-abc"], reverts: false, files: [] })).rejects.toThrow("returned 403");
  });
});
