"use client";

import type { DiffView } from "@factory/driver/lens";
import { CircleCheckIcon, MessageSquareIcon, PanelLeftIcon } from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { isTyping } from "@/components/kit/use-list-keys";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { UNTRUSTED, UntrustedNote } from "../lens-view";
import { type Composer, EASE, FileReview, type NumberedHunk } from "./diff-file";
import { FileTree } from "./file-tree";
import { type Anchor, anchorKey, buildTree, lineCodes, numberLines, partners } from "./lines";
import { type Draft, unsent } from "./message";
import type { ReviewOffer } from "./offer";
import { ReviewBase, ReviewToolbar } from "./review-toolbar";
import { ReviewPanel } from "./review-panel";
import { type Layout, useDrafts, useLayout } from "./stored";

const LAYOUTS: { id: Layout; label: string }[] = [
  { id: "split", label: "Split" },
  { id: "unified", label: "Unified" },
];

const toggled = (set: ReadonlySet<string>, path: string, on: boolean) => {
  const next = new Set(set);
  if (on) next.add(path);
  else next.delete(path);
  return next;
};

/** Below this container width the review is narrow, as devl's is: unified only, and the tree is a drawer that starts closed. */
const NARROW_PX = 900;
/** A jump ends once the window has not scrolled for this long. Until then scrolling never picks the active file, so the jump's own smooth scroll cannot override the file it chose. */
export const JUMP_QUIET_MS = 200;
/** A section whose top is at most this far below the viewport top is the one being read. The page header and the toolbar take the first 88 px. */
const ACTIVE_TOP_PX = 112;
const SENT_TOAST_MS = 2_800;

/** Tracks the container width. Crossing into narrow closes the tree, and crossing back opens it. */
function useNarrow() {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [treeOpen, setTreeOpen] = useState(true);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let was: boolean | null = null;
    const observer = new ResizeObserver(([entry]) => {
      const now = (entry?.contentRect.width ?? NARROW_PX) < NARROW_PX;
      if (now === was) return;
      was = now;
      setNarrow(now);
      setTreeOpen(!now);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, narrow, treeOpen, setTreeOpen };
}

/** Fits the tree column to the window: from its top, which sits lower until the header scrolls away, down to the page footer. */
function useWindowFill(on: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!on || !element) return;
    let frame = 0;
    const fit = () => {
      element.style.height = `calc(100dvh - var(--review-bottom,0px) - ${Math.max(element.getBoundingClientRect().top, 0)}px)`;
    };
    const onChange = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    fit();
    window.addEventListener("scroll", onChange, { passive: true });
    window.addEventListener("resize", onChange);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onChange);
      window.removeEventListener("resize", onChange);
    };
  }, [on]);
  return ref;
}

const UNTYPED_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "file", "color", "range", "image"]);

/** The Viewed box is an input, but a key pressed on it is meant for the page. */
const typingInto = (target: EventTarget | null) => (target instanceof HTMLInputElement ? !UNTYPED_INPUTS.has(target.type) : isTyping(target));

/** A keypress meant for the page: not typed into a field, not inside a dialog or popover, and with no modifier. */
function pageKey(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || typingInto(event.target)) return false;
  return !(event.target instanceof Element && event.target.closest('[role="dialog"],[role="alertdialog"],[role="menu"],[data-slot="popover-popup"]'));
}

function anchorAt(element: Element | null): Anchor | null {
  if (!(element instanceof HTMLElement) || element.dataset.anchorPath === undefined) return null;
  const { anchorPath: path, anchorSide: side, anchorLine: line } = element.dataset;
  return side === "old" || side === "new" ? { path, side, line: Number(line) } : null;
}

function KeyHints({ split }: { split: boolean }) {
  return (
    <div className="flex flex-col gap-1.5 border-t px-3 py-2.5 text-xs text-muted-foreground">
      <div className="flex items-center gap-1.5">
        <Kbd>J</Kbd>
        <Kbd>K</Kbd> files
        <Kbd className="ms-2">V</Kbd> viewed
        {split ? (
          <>
            <Kbd className="ms-2">S</Kbd> split
          </>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5">
        <Kbd>C</Kbd> comment
        <Kbd className="ms-2">N</Kbd> next
        <Kbd className="ms-2">R</Kbd> review
      </div>
    </div>
  );
}

interface CodeReviewProps {
  job: string;
  diff: DiffView;
  offer: ReviewOffer;
  /** Moves to the open question, which Request changes waits on. */
  onQuestion?: () => void;
  /** Read time and Refresh, in the toolbar. */
  tools: ReactNode;
  className?: string;
}

/** The Diff tab as devl's code review under the job's header: a Files changed toolbar with the Review button, a file tree, files to mark viewed, and line comments kept as drafts until one Review sends them. */
export function CodeReview({ job, diff, offer, onQuestion, tools, className }: CodeReviewProps) {
  const files = diff.files;
  const paths = useMemo(() => files.map((f) => f.path), [files]);
  const hunks = useMemo(
    () =>
      new Map(
        files.map((file) => [
          file.path,
          file.hunks.map((hunk): NumberedHunk => {
            const lines = numberLines(hunk);
            return { header: hunk.header, lines, partners: partners(lines) };
          }),
        ]),
      ),
    [files],
  );
  const tree = useMemo(() => buildTree(files), [files]);
  const lineCode = useMemo(() => lineCodes(hunks), [hunks]);
  const { drafts, setDrafts, saved } = useDrafts(job, diff.base);
  const gone = useMemo(() => new Set(drafts.filter((d) => !lineCode.has(anchorKey(d.anchor))).map((d) => d.id)), [drafts, lineCode]);
  const [layout, setLayout] = useLayout();
  const [viewed, setViewed] = useState<ReadonlySet<string>>(new Set());
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState<string | null>(paths[0] ?? null);
  const [composer, setComposer] = useState<Composer | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const sections = useRef(new Map<string, HTMLElement>());
  const { ref: rootRef, narrow, treeOpen, setTreeOpen } = useNarrow();
  const split = layout === "split" && !narrow;
  const column = useWindowFill(treeOpen && !narrow);

  useEffect(() => {
    if (sentAt === null) return;
    const timer = setTimeout(() => setSentAt(null), SENT_TOAST_MS);
    return () => clearTimeout(timer);
  }, [sentAt]);

  const comments = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of drafts) counts.set(d.anchor.path, (counts.get(d.anchor.path) ?? 0) + 1);
    return counts;
  }, [drafts]);

  const startJump = useRef((_path: string) => {});
  const goTo = (path: string) => {
    startJump.current(path);
    setActive(path);
    if (narrow) setTreeOpen(false);
    sections.current.get(path)?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  };

  const toggleViewed = (path: string) => {
    const on = !viewed.has(path);
    setViewed(toggled(viewed, path, on));
    setCollapsed((c) => toggled(c, path, on));
  };

  const openComposer = (next: Composer | null) => {
    if (next) setCollapsed((c) => toggled(c, next.anchor.path, false));
    setComposer(next);
    setSentAt(null);
  };

  const save = (at: Composer, body: string) => {
    setDrafts((all) => (at.editing ? all.map((d) => (d.id === at.editing ? { ...d, body } : d)) : [...all, { id: crypto.randomUUID(), anchor: at.anchor, code: at.code, body }]));
    setComposer(null);
  };

  const jump = (draft: Draft) => {
    setReviewOpen(false);
    setCollapsed((c) => toggled(c, draft.anchor.path, false));
    goTo(draft.anchor.path);
  };

  /** The first draft in a file after the active one, wrapping to the first draft in the diff. */
  const nextDraft = (): Draft | undefined => {
    const at = active === null ? -1 : paths.indexOf(active);
    const placed = drafts.filter((d) => !gone.has(d.id) && paths.includes(d.anchor.path)).sort((a, b) => paths.indexOf(a.anchor.path) - paths.indexOf(b.anchor.path));
    return placed.find((d) => paths.indexOf(d.anchor.path) > at) ?? placed[0];
  };

  const latest = useRef({ active, paths, toggleViewed, goTo, openComposer, layout, setLayout, narrow, treeOpen, setTreeOpen, lineCode, nextDraft, jump });
  useEffect(() => {
    latest.current = { active, paths, toggleViewed, goTo, openComposer, layout, setLayout, narrow, treeOpen, setTreeOpen, lineCode, nextDraft, jump };
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pageKey(event)) return;
      const now = latest.current;
      const key = event.key.toLowerCase();
      const move = key === "j" ? 1 : key === "k" ? -1 : 0;
      if (event.repeat && move === 0) return;
      if (move !== 0) {
        const at = now.active === null ? -1 : now.paths.indexOf(now.active);
        const next = now.paths[Math.min(Math.max(at + move, 0), now.paths.length - 1)];
        if (next === undefined) return;
        event.preventDefault();
        now.goTo(next);
        return;
      }
      switch (key) {
        case "v":
          if (now.active === null) return;
          event.preventDefault();
          now.toggleViewed(now.active);
          return;
        case "s":
          if (now.narrow) return;
          event.preventDefault();
          now.setLayout(now.layout === "split" ? "unified" : "split");
          return;
        case "c": {
          const anchor = anchorAt(document.activeElement);
          const code = anchor ? now.lineCode.get(anchorKey(anchor)) : undefined;
          if (!anchor || code === undefined) return;
          event.preventDefault();
          now.openComposer({ anchor, code, editing: null });
          return;
        }
        case "n": {
          const draft = now.nextDraft();
          if (!draft) return;
          event.preventDefault();
          now.jump(draft);
          return;
        }
        case "r":
          event.preventDefault();
          setReviewOpen(true);
          return;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Capture runs before every bubbling window listener, whatever their order, so the /jobs side panel sees the press
  // as handled and keeps itself open while Escape closes only the drawer.
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !pageKey(event)) return;
      const now = latest.current;
      if (!now.narrow || !now.treeOpen) return;
      event.preventDefault();
      now.setTreeOpen(false);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, []);

  useEffect(() => {
    let frame = 0;
    let jumpEnd: ReturnType<typeof setTimeout> | undefined;
    let jumping = false;
    let jumpedTo: string | null = null;
    // When the hold ends, the jumped-to file keeps the highlight while it is still on screen (a short last file never
    // reaches the top); if the reader scrolled it away during the hold, the file under the top line takes over.
    const endJump = () => {
      jumping = false;
      const rect = jumpedTo === null ? undefined : sections.current.get(jumpedTo)?.getBoundingClientRect();
      if (!rect || rect.bottom <= ACTIVE_TOP_PX || rect.top >= window.innerHeight) pick();
    };
    const holdJump = () => {
      clearTimeout(jumpEnd);
      jumpEnd = setTimeout(endJump, JUMP_QUIET_MS);
    };
    const pick = () => {
      let current: string | null = null;
      for (const path of latest.current.paths) {
        const top = sections.current.get(path)?.getBoundingClientRect().top;
        if (top !== undefined && top <= ACTIVE_TOP_PX) current = path;
      }
      if (current !== null) setActive(current);
    };
    const onScroll = () => {
      if (jumping) return holdJump();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(pick);
    };
    startJump.current = (path) => {
      jumping = true;
      jumpedTo = path;
      cancelAnimationFrame(frame);
      holdJump();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      startJump.current = () => {};
      cancelAnimationFrame(frame);
      clearTimeout(jumpEnd);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);
  const total = files.length + diff.omitted;
  const seen = paths.filter((p) => viewed.has(p)).length;
  const below = "calc(var(--review-top,0px) + 2.75rem)";
  const tall = "calc(100dvh - var(--review-top,0px) - 2.75rem - var(--review-bottom,0px))";

  return (
    <MotionConfig reducedMotion="user">
      <div ref={rootRef} className={cn("@container relative flex min-w-0 flex-col bg-background text-sm", className)}>
        <ReviewToolbar>
          <Button type="button" size="icon-sm" variant="ghost" aria-label={treeOpen ? "Hide file tree" : "Show file tree"} aria-pressed={treeOpen} onClick={() => setTreeOpen(!treeOpen)}>
            <PanelLeftIcon />
          </Button>
          <span className="font-medium whitespace-nowrap">Files changed</span>
          <span className="text-xs text-muted-foreground tabular-nums">{total}</span>
          <span className="font-mono text-xs whitespace-nowrap tabular-nums">
            <span className={additions > 0 ? "text-success-foreground" : "text-muted-foreground"}>+{additions}</span> <span className={deletions > 0 ? "text-destructive-foreground" : "text-muted-foreground"}>−{deletions}</span>
          </span>
          <div className="ms-auto flex min-w-0 items-center gap-3">
            <span className="hidden items-center gap-2 text-xs text-muted-foreground @xl:flex" aria-live="polite">
              <span className="whitespace-nowrap tabular-nums">
                {seen} of {files.length} viewed
              </span>
              <span className="h-1 w-16 overflow-hidden rounded-full bg-muted" aria-hidden>
                <motion.span
                  className="block h-full origin-left rounded-full bg-success"
                  initial={false}
                  animate={{ scaleX: files.length === 0 ? 0 : seen / files.length }}
                  transition={{ type: "spring", stiffness: 300, damping: 34 }}
                />
              </span>
            </span>
            {drafts.length > 0 ? (
              <span className="hidden items-center gap-1 text-xs text-muted-foreground @md:flex">
                <MessageSquareIcon aria-hidden className="size-3.5" />
                <span className="whitespace-nowrap tabular-nums">
                  {drafts.length} {drafts.length === 1 ? "draft" : "drafts"}
                </span>
              </span>
            ) : null}
            <ReviewBase base={diff.base} />
            <span className="flex items-center gap-2">{tools}</span>
            {narrow ? null : (
              <div role="group" aria-label="Diff layout" className="flex rounded-lg bg-muted p-0.5">
                {LAYOUTS.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={layout === id}
                    onClick={() => setLayout(id)}
                    className={cn(
                      "relative h-6 cursor-pointer rounded-md px-2 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      layout === id ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {layout === id ? <motion.span layoutId={`diff-layout-${job}`} className="absolute inset-0 rounded-md bg-background shadow-xs/5 dark:bg-accent" transition={{ type: "spring", stiffness: 520, damping: 42 }} /> : null}
                    <span className="relative">{label}</span>
                  </button>
                ))}
              </div>
            )}
            <ReviewPanel
              job={job}
              drafts={drafts}
              gone={gone}
              offer={offer}
              onQuestion={onQuestion}
              open={reviewOpen}
              onOpen={setReviewOpen}
              onJump={jump}
              onDelete={(id) => setDrafts((all) => all.filter((d) => d.id !== id))}
              onSent={(sent) => {
                setDrafts((all) => unsent(all, sent));
                setReviewOpen(false);
                setSentAt(Date.now());
              }}
            />
          </div>
        </ReviewToolbar>
        {saved ? null : (
          <p role="status" className="border-b bg-warning/8 px-4 py-1.5 text-xs text-warning-foreground">
            This browser will not store drafts. They last until you leave the page.
          </p>
        )}
        <section aria-label={UNTRUSTED} className="relative flex items-stretch" style={{ minHeight: tall }}>
          <AnimatePresence initial={false}>
            {treeOpen ? (
              <motion.div
                key={narrow ? "drawer" : "column"}
                initial={narrow ? { x: "-100%" } : { width: 0, opacity: 0 }}
                animate={narrow ? { x: 0 } : { width: 256, opacity: 1 }}
                exit={narrow ? { x: "-100%" } : { width: 0, opacity: 0 }}
                transition={{ duration: 0.22, ease: EASE }}
                className={cn("flex shrink-0 flex-col overflow-hidden border-e bg-sidebar", narrow ? "fixed inset-y-0 left-0 z-50 w-[272px] max-w-[85%] shadow-lg/10" : "sticky self-start")}
                style={narrow ? undefined : { top: below }}
              >
                <div ref={narrow ? undefined : column} className={cn("flex min-h-0 flex-col", narrow ? "w-full flex-1" : "w-64 min-w-64 flex-none")} style={narrow ? undefined : { height: tall }}>
                  <div className="min-h-0 flex-1 overflow-y-auto p-2 [scrollbar-width:thin]">
                    <FileTree tree={tree} active={active} viewed={viewed} comments={comments} onSelect={goTo} />
                  </div>
                  <KeyHints split={!narrow} />
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
          <AnimatePresence>
            {narrow && treeOpen ? (
              <motion.div aria-hidden key="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-40 bg-black/24" onClick={() => setTreeOpen(false)} />
            ) : null}
          </AnimatePresence>
          <div className="min-w-0 flex-1 bg-muted/30">
            <div className="flex flex-col gap-3 p-3 @3xl:p-4">
              <UntrustedNote />
              {files.map((file) => (
                <FileReview
                  key={file.path}
                  file={file}
                  hunks={hunks.get(file.path) ?? []}
                  layout={split ? "split" : "unified"}
                  viewed={viewed.has(file.path)}
                  collapsed={collapsed.has(file.path)}
                  active={active === file.path}
                  drafts={drafts.filter((d) => d.anchor.path === file.path)}
                  composer={composer?.anchor.path === file.path ? composer : null}
                  sectionRef={(element) => {
                    if (element) sections.current.set(file.path, element);
                    else sections.current.delete(file.path);
                  }}
                  onViewed={() => toggleViewed(file.path)}
                  onCollapsed={() => setCollapsed((c) => toggled(c, file.path, !c.has(file.path)))}
                  onComposer={openComposer}
                  onSave={save}
                  onDelete={(id) => setDrafts((all) => all.filter((d) => d.id !== id))}
                />
              ))}
              {diff.omitted > 0 || diff.truncated ? (
                <p className="text-xs text-muted-foreground">
                  {diff.omitted > 0 ? `${diff.omitted} more ${diff.omitted === 1 ? "file is" : "files are"} not shown. ` : ""}
                  {diff.truncated ? "The diff was cut at its size limit." : ""}
                </p>
              ) : null}
              <p className="py-4 text-center text-xs text-muted-foreground">
                That&apos;s every file. Press <Kbd>R</Kbd> to finish your review.
              </p>
            </div>
          </div>
        </section>
        <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-14 z-40 flex justify-center px-4">
          <AnimatePresence mode="popLayout">
            {sentAt !== null ? (
              <motion.div
                key={sentAt}
                role="status"
                initial={{ opacity: 0, y: 8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.98 }}
                transition={{ duration: 0.2, ease: EASE }}
                className="flex h-9 items-center gap-2 rounded-full border bg-popover px-4 text-sm shadow-lg/10"
              >
                <CircleCheckIcon aria-hidden className="size-4 text-success" />
                Sent to the agent
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
    </MotionConfig>
  );
}
