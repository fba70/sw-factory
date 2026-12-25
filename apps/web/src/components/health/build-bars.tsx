"use client";

import type { SnapshotBuildStatus } from "@factory/core";
import { AlertTriangleIcon, CheckCircle2Icon, CircleDashedIcon, XCircleIcon } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { KEYS, pressedKey } from "@/components/palette/shortcuts";
import { cn } from "@/lib/utils";
import { formatUtc } from "@/live/format";
import { BUILD_SLOTS as SLOTS } from "./build-slots";

export interface BarBuild {
  id: string;
  status: SnapshotBuildStatus;
  startedAt: Date;
  finishedAt: Date | null;
  /** First line only, and only for an owner. */
  error: string | null;
}

export type ImageState = "ready" | "building" | "stale" | "retired" | "failed";

export interface BarImage {
  id: string;
  name: string;
  detail: string;
  state: ImageState;
  builds: BarBuild[];
}

type Mark = "ready" | "building" | "failed" | "none";

/** One tone per build state: the bar, the legend and the image's state text all read it. */
export const BUILD_TONE = {
  ready: { bar: "bg-success", text: "text-success-foreground" },
  building: { bar: "bg-warning", text: "text-warning-foreground" },
  failed: { bar: "bg-destructive", text: "text-destructive-foreground" },
} as const;

const MARK: Record<Mark, { bar: string; label: string }> = {
  ready: { bar: BUILD_TONE.ready.bar, label: "Ready" },
  building: { bar: BUILD_TONE.building.bar, label: "Building" },
  failed: { bar: BUILD_TONE.failed.bar, label: "Failed" },
  none: { bar: "bg-muted-foreground/20", label: "No build" },
};
const markOf = (status: SnapshotBuildStatus): Mark => (status === "gone" ? "ready" : status);

const STATE: Record<ImageState, { label: string; text: string }> = {
  ready: { label: "Ready", text: BUILD_TONE.ready.text },
  building: { label: "Building", text: BUILD_TONE.building.text },
  stale: { label: "Stale", text: "text-warning-foreground" },
  retired: { label: "Retired", text: "text-warning-foreground" },
  failed: { label: "Failed", text: BUILD_TONE.failed.text },
};

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const COMPACT_SLOTS = 45;

function RollingNumber({ text, className }: { text: string; className?: string }) {
  const reduce = useReducedMotion();
  let d = 0;
  let o = 0;
  const glyphs = [...text]
    .reverse()
    .map((ch) => {
      const isDigit = ch >= "0" && ch <= "9";
      return { ch, key: isDigit ? `d${d++}` : `s${o++}${ch}`, digit: isDigit ? Number(ch) : null };
    })
    .reverse();
  return (
    <span className={cn("relative inline-flex whitespace-nowrap tabular-nums leading-none", className)}>
      <span className="sr-only">{text}</span>
      <span aria-hidden className="inline-flex [--row:1.15em]">
        {glyphs.map((g) =>
          g.digit === null ? (
            <span className="inline-block h-(--row) leading-(--row)" key={g.key}>
              {g.ch}
            </span>
          ) : (
            <span className="relative inline-block h-(--row) overflow-hidden" key={g.key} style={{ maskImage: "linear-gradient(transparent, black 18%, black 82%, transparent)" }}>
              <span className="invisible block leading-(--row)">0</span>
              <motion.span
                animate={{ y: `${-g.digit * 10}%` }}
                className="absolute inset-x-0 top-0 flex flex-col items-center"
                initial={false}
                transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 260, damping: 30 }}
              >
                {DIGITS.map((n) => (
                  <span className="block h-(--row) leading-(--row)" key={n}>
                    {n}
                  </span>
                ))}
              </motion.span>
            </span>
          ),
        )}
      </span>
    </span>
  );
}

function took(build: BarBuild): string | null {
  if (!build.finishedAt) return null;
  const minutes = Math.round((build.finishedAt.getTime() - build.startedAt.getTime()) / 60_000);
  return minutes < 1 ? "under a minute" : minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
}

const succeeded = (builds: readonly BarBuild[]) => {
  const settled = builds.filter((b) => b.status !== "building");
  return settled.length === 0 ? null : settled.filter((b) => b.status !== "failed").length / settled.length;
};

/** Whole percents everywhere, so the history card and the image rows read alike: 25%, 100%. 99.5% and up rounds down to 99 until every build succeeded. */
const percent = (share: number) => (share === 1 ? "100" : String(Math.min(99, Math.round(share * 100))));

function ImageRow({ image }: { image: BarImage }) {
  const reduce = useReducedMotion();
  const barsRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const [anchor, setAnchor] = useState({ x: 0, ratio: 0.5 });

  const padding = Math.max(0, SLOTS - image.builds.length);
  const slots: (BarBuild | null)[] = [...Array.from({ length: padding }, () => null), ...image.builds.slice(-SLOTS)];
  const share = succeeded(image.builds);
  const state = STATE[image.state];

  const bars = () => Array.from(barsRef.current?.children ?? []) as HTMLElement[];
  const firstShown = () => Math.max(0, bars().findIndex((b) => b.offsetWidth > 0));

  function select(i: number) {
    const el = bars()[i];
    const wrap = barsRef.current;
    if (!el || !wrap) return;
    const x = el.offsetLeft + el.offsetWidth / 2;
    setActive(i);
    setAnchor({ x, ratio: x / (wrap.clientWidth || 1) });
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const list = bars();
    const start = firstShown();
    let best = start;
    for (let i = start; i < list.length; i++) {
      const r = list[i]?.getBoundingClientRect();
      if (r && e.clientX >= r.left - 1) best = i;
      else break;
    }
    if (best !== active) select(best);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const cur = active ?? SLOTS - 1;
    const lo = firstShown();
    const key = pressedKey(KEYS.builds.inspect, e) ?? pressedKey(KEYS.builds.ends, e) ?? pressedKey(KEYS.builds.leave, e);
    if (key === "esc") return setActive(null);
    const next = key === "left" ? cur - 1 : key === "right" ? cur + 1 : key === "home" ? lo : key === "end" ? SLOTS - 1 : null;
    if (next === null) return;
    e.preventDefault();
    select(Math.max(lo, Math.min(SLOTS - 1, next)));
  }

  const build = active === null ? undefined : slots[active];
  const align = anchor.ratio < 0.22 ? "start" : anchor.ratio > 0.78 ? "end" : "center";

  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0" data-image={image.id}>
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-medium text-sm">{image.name}</span>
          <span className="hidden truncate text-muted-foreground text-xs @min-[26rem]:inline">{image.detail}</span>
        </div>
        <div className="flex shrink-0 items-baseline gap-2 text-xs">
          <span className={cn("font-medium", state.text)}>{state.label}</span>
          <span className="text-muted-foreground tabular-nums">{share === null ? "-" : `${percent(share)}%`}</span>
        </div>
      </div>

      <div className="relative">
        <div
          aria-label={`${image.name}, newest ${image.builds.length === 1 ? "build" : `${image.builds.length} builds`}${share === null ? "" : `, ${percent(share)}% succeeded`}. Arrow keys to inspect builds.`}
          className="flex h-8 cursor-default touch-pan-y gap-[2px] rounded-sm outline-none ring-offset-2 ring-offset-card focus-visible:ring-2 focus-visible:ring-ring"
          onBlur={() => setActive(null)}
          onFocus={(e) => e.currentTarget.matches(":focus-visible") && select(SLOTS - 1)}
          onKeyDown={onKeyDown}
          onPointerCancel={() => setActive(null)}
          onPointerDown={onPointerMove}
          onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
          onPointerMove={onPointerMove}
          ref={barsRef}
          role="application"
          tabIndex={0}
        >
          {slots.map((slot, i) => (
            <motion.span
              animate={{ scaleY: 1 }}
              className={cn(
                "relative h-full min-w-0 flex-1 rounded-[calc(var(--radius)*0.2)]",
                MARK[slot ? markOf(slot.status) : "none"].bar,
                active !== null && active !== i && "opacity-45",
                i < SLOTS - COMPACT_SLOTS && "@max-[26rem]:hidden",
              )}
              initial={{ scaleY: 0.3 }}
              key={slot?.id ?? `none-${i}`}
              style={{ originY: 1 }}
              transition={{ duration: reduce ? 0 : 0.3, delay: reduce ? 0 : Math.min(0.4, i * 0.004), ease: [0.23, 1, 0.32, 1] }}
            />
          ))}
        </div>

        <AnimatePresence>
          {active !== null ? (
            <motion.div
              animate={{ opacity: 1, scale: 1 }}
              className={cn(
                "pointer-events-none absolute bottom-full z-20 mb-2 w-56 rounded-xl border bg-popover p-2.5 text-popover-foreground text-xs shadow-lg/5",
                align === "center" && "-translate-x-1/2",
                align === "end" && "-translate-x-full",
              )}
              exit={{ opacity: 0, transition: { duration: reduce ? 0 : 0.1 } }}
              initial={{ opacity: 0, scale: reduce ? 1 : 0.96 }}
              style={{ left: anchor.x + (align === "start" ? -6 : align === "end" ? 6 : 0), originX: align === "start" ? 0 : align === "end" ? 1 : 0.5, originY: 1 }}
              transition={{ duration: reduce ? 0 : 0.14, ease: [0.23, 1, 0.32, 1] }}
            >
              {build ? (
                <>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium tabular-nums">{formatUtc(build.startedAt, new Date())}</span>
                    <span className="text-muted-foreground tabular-nums">{took(build) ?? "running"}</span>
                  </div>
                  <div className="mt-2 flex items-start gap-2 border-t pt-2">
                    <span className={cn("mt-1 size-1.5 shrink-0 rounded-full", MARK[markOf(build.status)].bar)} />
                    <span className="min-w-0 flex-1 text-pretty">{build.status === "gone" ? "Ready, since retired" : MARK[markOf(build.status)].label}</span>
                  </div>
                  {build.error ? <p className="mt-1.5 line-clamp-3 break-words font-mono text-[11px] text-muted-foreground">{build.error}</p> : null}
                </>
              ) : (
                <p className="text-muted-foreground">No build in this slot yet</p>
              )}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </li>
  );
}

/** Each snapshot image's newest builds as bars, after devl's uptime bars. The factory keeps no uptime history, so builds stand in for days. */
/** `ticking` is false while reconcile has never run, which is what starts a build. */
export function BuildBars({ images, ticking, className }: { images: BarImage[]; ticking: boolean; className?: string }) {
  const worst = images.some((i) => i.state === "failed") ? "failed" : images.some((i) => i.state !== "ready") ? "waiting" : images.length === 0 ? "none" : "ready";
  const affected = images.filter((i) => i.state !== "ready");
  const all = images.flatMap((i) => i.builds);
  const share = succeeded(all);

  return (
    <section aria-label="Snapshot builds" className={cn("@container w-full rounded-xl border bg-card text-card-foreground", className)}>
      <header className={cn("flex items-start justify-between gap-3 p-4", images.length > 0 && "border-b")}>
        <div className="flex min-w-0 items-start gap-2.5">
          <span className={cn("mt-0.5 flex size-5 shrink-0 items-center justify-center [&_svg]:size-5", worst === "none" && "text-muted-foreground", worst === "ready" && "text-success", worst === "waiting" && "text-warning", worst === "failed" && "text-destructive")}>
            {worst === "none" ? <CircleDashedIcon /> : worst === "ready" ? <CheckCircle2Icon /> : worst === "waiting" ? <AlertTriangleIcon /> : <XCircleIcon />}
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="text-balance font-medium text-sm">
              {images.length === 0 ? "No warm snapshot yet" : worst === "ready" ? "Every snapshot is ready" : `${worst === "failed" ? "Build failed" : "Not ready"}: ${affected.map((i) => i.name).join(", ")}`}
            </h2>
            <p className="text-muted-foreground text-xs tabular-nums">
              {images.length === 0
                ? ticking
                  ? "Reconcile builds one for each enabled repository that has a recipe. Until then, jobs start from the agent image."
                  : "Reconcile has not run yet. It builds one for each enabled repository that has a recipe."
                : `${all.length} ${all.length === 1 ? "build" : "builds"}. Keeps the newest ${SLOTS} builds per repository.`}
            </p>
          </div>
        </div>
        {share === null ? null : (
          <div className="flex shrink-0 flex-col items-end gap-0.5">
            <RollingNumber className="font-semibold text-lg tracking-tight" text={`${percent(share)}%`} />
            <span className="text-muted-foreground text-xs">succeeded</span>
          </div>
        )}
      </header>

      {images.length === 0 ? null : (
        <>
          <ul className="flex flex-col divide-y px-4 pt-4 pb-3">
            {images.map((image) => (
              <ImageRow image={image} key={image.id} />
            ))}
          </ul>
          <footer className="flex items-center justify-between gap-3 px-4 pb-4 text-muted-foreground text-xs">
            <span>Older</span>
            <div className="hidden items-center gap-3 @min-[26rem]:flex">
              {(["ready", "building", "failed"] as const).map((m) => (
                <span className="inline-flex items-center gap-1.5" key={m}>
                  <span className={cn("h-2.5 w-1 rounded-full", MARK[m].bar)} />
                  {MARK[m].label}
                </span>
              ))}
            </div>
            <span>Newest</span>
          </footer>
        </>
      )}
    </section>
  );
}
