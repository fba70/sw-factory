"use client";

import type { DiffFile } from "@factory/driver/lens";
import { CheckIcon, ChevronRightIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Fragment, type ReactNode, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { type Grammar, grammarOf, highlight } from "./highlight";
import { type Anchor, anchorOf, changedRange, type Line, type LineKind, sameAnchor, splitRows } from "./lines";
import { anchorLabel, type Draft } from "./message";
import { COMMENT_MAX, type Layout } from "./stored";

export const EASE = [0.23, 1, 0.32, 1] as const;

export const NOTICE: Record<DiffFile["notices"][number]["reason"], string> = {
  type_changed: "Type changed",
  not_a_file: "Not a file",
  unreadable: "Unreadable",
  cut: "Cut",
};

/** The line a comment is being written on, and the draft it replaces when it edits one. */
export interface Composer {
  anchor: Anchor;
  code: string;
  editing: string | null;
}

export interface NumberedHunk {
  header: string;
  lines: Line[];
  partners: Map<Line, Line>;
}

const ROW: Record<LineKind, string> = { add: "bg-success/8 dark:bg-success/10", del: "bg-destructive/8 dark:bg-destructive/10", ctx: "" };
const GUTTER: Record<LineKind, string> = {
  add: "bg-success/14 text-success-foreground/80 shadow-[inset_2px_0_0_var(--color-success)] dark:bg-success/16",
  del: "bg-destructive/14 text-destructive-foreground/80 shadow-[inset_2px_0_0_var(--color-destructive)] dark:bg-destructive/16",
  ctx: "text-muted-foreground",
};
const SIGN: Record<LineKind, string> = { add: "+", del: "−", ctx: "" };
const WORD_MARK: Record<LineKind, string> = { add: "bg-success/24", del: "bg-destructive/22", ctx: "" };

function CodeText({ line, partner, grammar }: { line: Line; partner: Line | undefined; grammar: Grammar }) {
  if (!partner || line.kind === "ctx") return <>{highlight(line.text, grammar)}</>;
  const range = line.kind === "del" ? changedRange(line.text, partner.text) : changedRange(partner.text, line.text);
  const end = line.kind === "del" ? range.endA : range.endB;
  if (end <= range.start || (range.start === 0 && end === line.text.length)) return <>{highlight(line.text, grammar)}</>;
  return (
    <>
      {highlight(line.text.slice(0, range.start), grammar)}
      <mark className={cn("rounded-[calc(var(--radius)*0.3)] text-inherit", WORD_MARK[line.kind])}>{highlight(line.text.slice(range.start, end), grammar)}</mark>
      {highlight(line.text.slice(end), grammar)}
    </>
  );
}

const lineLabel = (anchor: Anchor) => `Comment on ${anchor.side === "old" ? "removed line" : "line"} ${anchor.line}`;

/** The line number cells, as one button that opens a comment on the line. */
function Gutter({ path, line, numbers, onComment }: { path: string; line: Line; numbers: (number | null)[]; onComment: (composer: Composer) => void }) {
  const anchor = anchorOf(path, line);
  // Unified rows carry both numbers. A narrow file shows one, as devl's does: the old number on a removed line, the new one elsewhere.
  const dropped = numbers.length === 2 ? (line.kind === "del" ? 1 : 0) : -1;
  const cells = numbers.map((n, i) => (
    <span key={i} className={cn("w-10 shrink-0 px-1.5 text-right tabular-nums", i === dropped && "hidden @md:block")}>
      {n ?? ""}
    </span>
  ));
  if (!anchor) return <span className={cn("flex shrink-0 select-none tabular-nums", GUTTER[line.kind])}>{cells}</span>;
  return (
    <button
      type="button"
      aria-label={lineLabel(anchor)}
      data-anchor-path={anchor.path}
      data-anchor-side={anchor.side}
      data-anchor-line={anchor.line}
      onClick={() => onComment({ anchor, code: line.text, editing: null })}
      className={cn(
        "group/gutter relative flex shrink-0 cursor-pointer select-none outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        GUTTER[line.kind],
      )}
    >
      {cells}
      <span
        aria-hidden
        className="absolute top-0.5 left-1 flex size-4 items-center justify-center rounded bg-primary text-primary-foreground opacity-0 transition-[opacity,scale] duration-100 ease-out group-hover/line:opacity-100 group-focus-visible/gutter:opacity-100 group-active/gutter:scale-90"
      >
        <PlusIcon className="size-3" strokeWidth={3} />
      </span>
    </button>
  );
}

function LineBody({ line, partner, grammar }: { line: Line; partner: Line | undefined; grammar: Grammar }) {
  return (
    <>
      <span className="w-4 shrink-0 text-center text-faint-foreground select-none">{SIGN[line.kind]}</span>
      <span className="min-w-0 flex-1 pe-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
        <CodeText line={line} partner={partner} grammar={grammar} />
      </span>
    </>
  );
}

function DraftCard({ draft, onEdit, onDelete }: { draft: Draft; onEdit: () => void; onDelete: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: EASE }}
      className="mx-3 my-2 flex max-w-2xl items-start gap-2.5 rounded-xl border bg-card px-3 py-2.5 font-sans shadow-xs/5"
      data-draft={draft.id}
    >
      <Badge variant="outline" className="mt-px shrink-0">
        Draft
      </Badge>
      <p className="min-w-0 flex-1 text-[13px] leading-5 text-pretty text-foreground/90 whitespace-pre-wrap [overflow-wrap:anywhere]">{draft.body}</p>
      <Button type="button" size="icon-xs" variant="ghost" aria-label={`Edit comment on ${anchorLabel(draft.anchor)}`} onClick={onEdit}>
        <PencilIcon />
      </Button>
      <Button type="button" size="icon-xs" variant="ghost" aria-label={`Delete comment on ${anchorLabel(draft.anchor)}`} onClick={onDelete}>
        <Trash2Icon />
      </Button>
    </motion.div>
  );
}

function CommentBox({ initial, onCancel, onSave }: { initial: string; onCancel: () => void; onSave: (body: string) => void }) {
  const [body, setBody] = useState(initial);
  const save = () => {
    if (body.trim()) onSave(body.trim());
  };
  return (
    <motion.div
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: EASE }}
      className="mx-3 my-2 flex max-w-2xl flex-col gap-2 rounded-xl border bg-card p-2 font-sans shadow-xs/5"
    >
      <textarea
        aria-label="Comment"
        autoFocus
        rows={3}
        maxLength={COMMENT_MAX}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
          if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          }
        }}
        placeholder="What should the agent change here?"
        className="min-h-20 w-full resize-none rounded-lg border bg-background px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground/72 focus-visible:border-ring/60 focus-visible:ring-3 focus-visible:ring-ring/16 dark:bg-input/32"
      />
      <div className="flex items-center justify-end gap-1.5">
        <span className="me-auto ps-1 text-xs text-muted-foreground">
          <Kbd className="h-4 text-[10px]">⌘↵</Kbd> to save as a draft
        </span>
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" size="xs" disabled={!body.trim()} onClick={save}>
          {initial ? "Save" : "Add comment"}
        </Button>
      </div>
    </motion.div>
  );
}

export interface FileReviewProps {
  file: DiffFile;
  hunks: NumberedHunk[];
  layout: Layout;
  viewed: boolean;
  collapsed: boolean;
  active: boolean;
  drafts: Draft[];
  composer: Composer | null;
  sectionRef: (element: HTMLElement | null) => void;
  onViewed: () => void;
  onCollapsed: () => void;
  onComposer: (composer: Composer | null) => void;
  onSave: (composer: Composer, body: string) => void;
  onDelete: (id: string) => void;
}

/** One changed file, as devl's file card: a sticky header with the Viewed box, then its hunks with numbered lines, word marks and the drafts on them. */
export function FileReview(props: FileReviewProps) {
  const { file, hunks, layout, viewed, collapsed, active, drafts, composer, sectionRef, onViewed, onCollapsed, onComposer, onSave, onDelete } = props;
  const slash = file.path.lastIndexOf("/");
  const silent = file.hunks.length === 0 && file.notices.length === 0;
  const grammar = grammarOf(file.path);
  const split = layout === "split";

  /** The drafts and the open composer under a line. In split view a new-side line's extras sit under the right column. */
  const extras = (anchor: Anchor | null): ReactNode => {
    if (!anchor) return null;
    const here = drafts.filter((d) => sameAnchor(d.anchor, anchor));
    const open = composer !== null && sameAnchor(composer.anchor, anchor) ? composer : null;
    if (here.length === 0 && !open) return null;
    return (
      <div className={cn("border-y bg-muted/30 py-1", split && "grid grid-cols-2")}>
        <div className={cn("min-w-0", split && (anchor.side === "new" ? "col-start-2" : "col-start-1"))}>
          {here.map((draft) =>
            open?.editing === draft.id ? null : (
              <DraftCard key={draft.id} draft={draft} onEdit={() => onComposer({ anchor: draft.anchor, code: draft.code, editing: draft.id })} onDelete={() => onDelete(draft.id)} />
            ),
          )}
          {open ? <CommentBox key={open.editing ?? "new"} initial={here.find((d) => d.id === open.editing)?.body ?? ""} onCancel={() => onComposer(null)} onSave={(body) => onSave(open, body)} /> : null}
        </div>
      </div>
    );
  };

  return (
    <section
      ref={sectionRef}
      aria-label={file.path}
      data-active={active || undefined}
      className={cn("scroll-mt-14 overflow-clip rounded-xl border bg-card shadow-xs/5 transition-[border-color] duration-200", active && "border-ring/32")}
    >
      <div className={cn("sticky top-[calc(var(--review-top,0px)+2.75rem)] z-10 flex h-10 items-center gap-2 bg-card ps-1.5 pe-2", !collapsed && "border-b")}>
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? `Expand ${file.path}` : `Collapse ${file.path}`}
          onClick={onCollapsed}
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRightIcon className={cn("size-4 transition-transform duration-200 ease-out", !collapsed && "rotate-90")} />
        </button>
        <span className="min-w-0 flex-1 truncate font-mono text-xs">
          {slash >= 0 ? <span className="text-muted-foreground">{file.path.slice(0, slash + 1)}</span> : null}
          <span className="font-medium text-foreground">{file.path.slice(slash + 1)}</span>
        </span>
        {file.status === "added" ? (
          <Badge variant="success" className="hidden @md:inline-flex">
            New
          </Badge>
        ) : file.status === "deleted" ? (
          <Badge variant="error" className="hidden @md:inline-flex">
            Deleted
          </Badge>
        ) : null}
        {file.binary ? <Badge variant="outline">binary</Badge> : null}
        {[...new Set(file.notices.map((n) => n.reason))].map((reason) => (
          <Badge key={reason} variant="outline">
            {NOTICE[reason].toLowerCase()}
          </Badge>
        ))}
        <span className="hidden shrink-0 font-mono text-xs tabular-nums @md:inline">
          <span className="text-success-foreground">+{file.additions}</span>
          {file.deletions > 0 ? <span className="ms-1 text-destructive-foreground">−{file.deletions}</span> : null}
        </span>
        <label className="flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs text-muted-foreground transition-colors focus-within:ring-2 focus-within:ring-ring hover:text-foreground has-checked:border-success/40 has-checked:bg-success/8 has-checked:text-success-foreground">
          <input type="checkbox" className="sr-only" checked={viewed} onChange={onViewed} />
          <span aria-hidden className={cn("flex size-3.5 items-center justify-center rounded-[calc(var(--radius)*0.4)] border transition-colors", viewed ? "border-success bg-success text-white" : "border-muted-foreground/50")}>
            {viewed ? <CheckIcon className="size-2.5" strokeWidth={3} /> : null}
          </span>
          Viewed
        </label>
      </div>
      <AnimatePresence initial={false}>
        {collapsed ? null : (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22, ease: EASE }} className="overflow-hidden">
            <div className="font-mono text-[12px] leading-5">
              {file.notices.map((notice, i) => (
                <p key={i} className="border-b px-3 py-2 font-sans text-muted-foreground last:border-b-0">
                  <span className="font-medium text-foreground">{NOTICE[notice.reason]}:</span> {notice.detail}
                </p>
              ))}
              {hunks.map((hunk, hi) => (
                <Fragment key={hi}>
                  <div className="flex items-center gap-2 bg-info/6 px-3 py-1 text-info-foreground dark:bg-info/10">
                    {hi > 0 ? <span aria-hidden className="text-[11px]">⋯</span> : null}
                    <span className="truncate">{hunk.header}</span>
                  </div>
                  {split
                    ? splitRows(hunk.lines).map(({ left, right }, ri) => (
                        <Fragment key={ri}>
                          <div className="grid grid-cols-2">
                            <div className={cn("group/line flex min-w-0 border-e", left ? ROW[left.kind] : "bg-muted/40")}>
                              {left ? (
                                <>
                                  {left.kind === "del" ? (
                                    <Gutter path={file.path} line={left} numbers={[left.old]} onComment={onComposer} />
                                  ) : (
                                    <span className={cn("w-10 shrink-0 px-1.5 text-right tabular-nums select-none", GUTTER.ctx)}>{left.old}</span>
                                  )}
                                  <LineBody line={left} partner={hunk.partners.get(left)} grammar={grammar} />
                                </>
                              ) : null}
                            </div>
                            <div className={cn("group/line flex min-w-0", right ? ROW[right.kind] : "bg-muted/40")}>
                              {right ? (
                                <>
                                  <Gutter path={file.path} line={right} numbers={[right.new]} onComment={onComposer} />
                                  <LineBody line={right} partner={hunk.partners.get(right)} grammar={grammar} />
                                </>
                              ) : null}
                            </div>
                          </div>
                          {left?.kind === "del" ? extras(anchorOf(file.path, left)) : null}
                          {right ? extras(anchorOf(file.path, right)) : null}
                        </Fragment>
                      ))
                    : hunk.lines.map((line, li) => (
                        <Fragment key={li}>
                          <div className={cn("group/line flex", ROW[line.kind])}>
                            <Gutter path={file.path} line={line} numbers={[line.old, line.new]} onComment={onComposer} />
                            <LineBody line={line} partner={hunk.partners.get(line)} grammar={grammar} />
                          </div>
                          {extras(anchorOf(file.path, line))}
                        </Fragment>
                      ))}
                </Fragment>
              ))}
              {silent ? <p className="px-3 py-2 font-sans text-muted-foreground">{file.binary ? "Binary file, not shown." : "No text changes to show."}</p> : null}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
