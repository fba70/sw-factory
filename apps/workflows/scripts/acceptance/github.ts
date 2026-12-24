import { revertMarker } from "@factory/github";
import { z } from "zod";

export const REVERT_MARKER_PREFIX = revertMarker("", false).replace(" -->", "");

export interface PullView {
  number: number;
  title: string;
  body: string;
  head: string;
  state: "open" | "closed";
  merged: boolean;
}

export interface CommentView {
  body: string;
  bot: boolean;
}

export interface RepoQuery {
  heads: readonly string[];
  reverts: boolean;
  files: readonly string[];
}

export interface RepoSnapshot {
  pulls: PullView[];
  comments: Record<number, CommentView[]>;
  files: Record<string, boolean>;
}

export interface RepoReader {
  read(query: RepoQuery): Promise<RepoSnapshot>;
}

const PER_PAGE = 100;
const MAX_PAGES = 10;
const REVERT_PAGES = 3;

const Pull = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(["open", "closed"]),
  merged_at: z.string().nullable(),
  head: z.object({ ref: z.string() }),
});
const Comment = z.object({ body: z.string().nullable(), user: z.object({ type: z.string() }).nullable() });

const viewOf = (p: z.infer<typeof Pull>): PullView => ({ number: p.number, title: p.title, body: p.body ?? "", head: p.head.ref, state: p.state, merged: p.merged_at !== null });

export function repoReader(repo: string, token: string | null, fetchFn: typeof fetch = fetch): RepoReader {
  const [owner] = repo.split("/");
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}) };

  const get = async (path: string, absent: "throws" | "allowed"): Promise<Response> => {
    const response = await fetchFn(`https://api.github.com/repos/${repo}${path}`, { headers });
    if (!response.ok && !(absent === "allowed" && response.status === 404)) throw new Error(`GitHub GET ${path} returned ${response.status}`);
    return response;
  };

  async function pages<T>(path: string, item: z.ZodType<T>, { cap, past }: { cap: number; past: "throws" | "stops" } = { cap: MAX_PAGES, past: "throws" }): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; page <= cap; page++) {
      const sep = path.includes("?") ? "&" : "?";
      const response = await get(`${path}${sep}per_page=${PER_PAGE}&page=${page}`, "throws");
      const batch = z.array(item).parse(await response.json());
      all.push(...batch);
      if (batch.length < PER_PAGE) return all;
    }
    if (past === "stops") return all;
    throw new Error(`GitHub GET ${path} has more than ${cap} pages`);
  }

  return {
    async read(query) {
      const byNumber = new Map<number, PullView>();
      for (const head of query.heads) {
        for (const p of await pages(`/pulls?state=all&head=${encodeURIComponent(`${owner}:${head}`)}`, Pull)) byNumber.set(p.number, viewOf(p));
      }
      const jobPulls = [...byNumber.values()];
      if (query.reverts) {
        for (const p of await pages("/pulls?state=all&sort=created&direction=desc", Pull, { cap: REVERT_PAGES, past: "stops" })) if ((p.body ?? "").includes(REVERT_MARKER_PREFIX)) byNumber.set(p.number, viewOf(p));
      }
      const comments: Record<number, CommentView[]> = {};
      for (const p of jobPulls) comments[p.number] = (await pages(`/issues/${p.number}/comments`, Comment)).map((c) => ({ body: c.body ?? "", bot: c.user?.type === "Bot" }));
      const files: Record<string, boolean> = {};
      // GitHub answers 404 for every path of a repo the token cannot see, so a missing file means nothing until the repo itself reads.
      if (query.files.length > 0 && (await get("", "allowed")).status === 404) throw new Error(`cannot read ${repo}: set ACCEPTANCE_GITHUB_TOKEN to a token that can read it`);
      for (const path of query.files) files[path] = (await get(`/contents/${path.split("/").map(encodeURIComponent).join("/")}`, "allowed")).status !== 404;
      return { pulls: [...byNumber.values()], comments, files };
    },
  };
}
