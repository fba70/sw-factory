"use client";

import { useCallback, useEffect, useState } from "react";
import { z } from "zod";
import type { Draft } from "./message";

export const COMMENT_MAX = 2_000;

const StoredDrafts = z.array(
  z.object({
    id: z.string().min(1),
    anchor: z.object({ path: z.string().min(1), side: z.enum(["old", "new"]), line: z.number().int().positive() }),
    code: z.string(),
    body: z.string().max(COMMENT_MAX),
  }),
);

function read<T>(key: string, schema: z.ZodType<T>, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

/** False when the storage is full or blocked, so the value lives in memory only. */
function write(key: string, value: unknown, empty: boolean): boolean {
  try {
    if (empty) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** Drafts survive a reload. They are kept per job and per diff base, so a new attempt's diff starts with none. */
export const draftsKey = (job: string, base: string) => `factory.review.${job}.${base}`;

/** Read from storage whenever the job or the base changes, so one job's drafts never show on another. `saved` is false while the browser refuses to store them. */
export function useDrafts(job: string, base: string): { drafts: Draft[]; setDrafts: (next: (drafts: Draft[]) => Draft[]) => void; saved: boolean } {
  const key = draftsKey(job, base);
  const [held, setHeld] = useState(() => ({ key, drafts: read(key, StoredDrafts, []) }));
  if (held.key !== key) setHeld({ key, drafts: read(key, StoredDrafts, []) });
  const drafts = held.key === key ? held.drafts : [];
  const [saved, setSaved] = useState(true);
  useEffect(() => setSaved(write(held.key, held.drafts, held.drafts.length === 0)), [held]);
  const setDrafts = useCallback((next: (drafts: Draft[]) => Draft[]) => setHeld((h) => ({ ...h, drafts: next(h.drafts) })), []);
  return { drafts, setDrafts, saved };
}

const LAYOUT_KEY = "factory.diff.layout";
const Layout = z.enum(["split", "unified"]);
export type Layout = z.infer<typeof Layout>;

export function useLayout(): [Layout, (layout: Layout) => void] {
  const [layout, setLayout] = useState<Layout>(() => read(LAYOUT_KEY, Layout, "unified"));
  return [
    layout,
    (next) => {
      setLayout(next);
      write(LAYOUT_KEY, next, false);
    },
  ];
}
