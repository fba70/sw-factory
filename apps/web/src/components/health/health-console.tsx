"use client";

import type { HealthLevel, HealthSection } from "@factory/core";
import { CheckIcon, CircleAlertIcon, TriangleAlertIcon } from "lucide-react";
import { MotionConfig, motion } from "motion/react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { insideLayer, isTyping } from "@/components/kit/use-list-keys";
import { KEYS, type KeyToken, pressedKey } from "@/components/palette/shortcuts";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { openingCheck } from "../../health-view";

export const LEVEL: Record<HealthLevel, { label: string; dot: string; text: string; pill: string }> = {
  ok: { label: "OK", dot: "bg-success", text: "text-success-foreground", pill: "bg-success/10 text-success-foreground" },
  warn: { label: "Warning", dot: "bg-warning", text: "text-warning-foreground", pill: "bg-warning/12 text-warning-foreground" },
  error: { label: "Problem", dot: "bg-destructive", text: "text-destructive-foreground", pill: "bg-destructive/10 text-destructive-foreground" },
};

const ICON: Record<HealthLevel, typeof CheckIcon> = { ok: CheckIcon, warn: TriangleAlertIcon, error: CircleAlertIcon };

export interface ConsoleCheck {
  id: HealthSection;
  title: string;
  description: string;
  level: HealthLevel;
  /** One line for the row. */
  reading: ReactNode;
  /** Null for a check with no time to show, such as configuration nobody has saved. */
  updated: ReactNode | null;
  reasons: string[];
  detail: ReactNode;
  fix: ReactNode;
}

const MOVE_BY_KEY: Partial<Record<KeyToken, 1 | -1>> = { j: 1, k: -1, down: 1, up: -1 };
const ARROWS: ReadonlySet<KeyToken> = new Set(["up", "down"]);

/** The checks list and the selected check's detail, after devl's status console. */
/** `opening` names a check to open on in place of the worst one, such as Snapshots when a base build notice shows there. */
export function HealthConsole({ checks, history, opening = null }: { checks: ConsoleCheck[]; history: ReactNode; opening?: HealthSection | null }) {
  const [selected, setSelected] = useState(() => openingCheck(checks, opening));
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const listRef = useRef<HTMLDivElement>(null);

  const pick = (i: number, focus = true) => {
    const next = Math.max(0, Math.min(checks.length - 1, i));
    setSelected(next);
    if (focus) rowRefs.current[next]?.focus({ preventScroll: true });
  };

  // 1-5 and J/K work from anywhere on the page, as the header's hint says. The arrows move only inside the list, so they still scroll the page.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const inList = e.target instanceof Node && listRef.current?.contains(e.target) === true;
      if (insideLayer(e.target) && !inList) return;
      const token = pressedKey(KEYS.health.move, e);
      if (token !== null && !ARROWS.has(token)) {
        e.preventDefault();
        pick(selected + (MOVE_BY_KEY[token] ?? 0));
        return;
      }
      const n = pressedKey(KEYS.health.pick, e) ? Number(e.key) : 0;
      if (n >= 1 && n <= checks.length) pick(n - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const token = pressedKey(KEYS.health.move, e);
    const move = token !== null && ARROWS.has(token) ? MOVE_BY_KEY[token] : undefined;
    if (move === undefined) return;
    e.preventDefault();
    pick(selected + move);
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="@container text-sm">
        <div className="grid grid-cols-1 gap-4 @4xl:grid-cols-[minmax(0,1fr)_380px]">
            <section aria-label="Checks" className="min-w-0 self-start overflow-hidden rounded-xl border bg-card @4xl:col-start-1 @4xl:row-start-1">
              <div className="flex h-11 items-center justify-between gap-3 border-b px-3">
                <h2 className="font-medium">Checks</h2>
                <span className="hidden truncate text-muted-foreground text-xs @lg:inline">
                  Press <Kbd>1</Kbd>–<Kbd>{checks.length}</Kbd> or <Kbd>J</Kbd> <Kbd>K</Kbd>
                </span>
              </div>
              <div aria-hidden className="hidden h-8 items-center gap-4 border-b bg-muted/40 px-3 text-[11px] text-muted-foreground @xl:flex">
                <span className="w-44 shrink-0">Check</span>
                <span className="min-w-0 flex-1">Reading</span>
                <span className="w-24 text-right">Updated</span>
              </div>
              <div aria-label="Checks" aria-orientation="vertical" className="flex flex-col divide-y" onKeyDown={onListKey} ref={listRef} role="listbox">
                {checks.map((check, i) => {
                  const on = selected === i;
                  const calm = check.level === "ok";
                  const level = LEVEL[check.level];
                  return (
                    <button
                      aria-controls={`check-${check.id}`}
                      aria-label={`${check.title}, ${level.label}`}
                      aria-selected={on}
                      className={cn(
                        "group/row relative flex min-h-11 min-w-0 cursor-pointer items-center gap-4 px-3 py-2 text-left outline-none transition-[background-color] duration-150 ease-out focus-ring-inset",
                        on ? "bg-accent/70" : "hover:bg-accent/40",
                      )}
                      data-check={check.id}
                      data-level={check.level}
                      key={check.id}
                      onClick={() => pick(i, false)}
                      ref={(el) => {
                        rowRefs.current[i] = el;
                      }}
                      role="option"
                      tabIndex={on ? 0 : -1}
                      type="button"
                    >
                      {on && <motion.span className="absolute inset-y-0 left-0 w-0.5 bg-primary" layoutId="health-check-rail" transition={{ type: "spring", stiffness: 520, damping: 42 }} />}
                      <span className="flex min-w-0 flex-1 items-center gap-2.5 @xl:w-44 @xl:flex-none">
                        <span className="relative flex size-2 shrink-0">
                          {!calm && <span className={cn("absolute inset-0 rounded-full opacity-60 motion-safe:animate-ping motion-reduce:hidden", level.dot)} />}
                          <span className={cn("relative size-2 rounded-full", level.dot)} />
                        </span>
                        <span className="min-w-0 font-medium leading-tight">{check.title}</span>
                        {!calm && <span className={cn("shrink-0 text-xs", level.text)}>{level.label}</span>}
                      </span>
                      <span className="hidden min-w-0 flex-1 truncate text-[13px] text-muted-foreground @xl:block">{check.reading}</span>
                      <span className="w-24 shrink-0 text-right text-muted-foreground text-xs tabular-nums">{check.updated ?? "–"}</span>
                    </button>
                  );
                })}
              </div>
            </section>

          <div className="flex min-w-0 flex-col gap-4 self-start @4xl:col-start-2 @4xl:row-start-1 @4xl:self-stretch">
            {checks.map((check, i) => (
              <CheckDetail check={check} key={check.id} on={selected === i} />
            ))}
          </div>
          <div className="min-w-0 @4xl:col-span-2">{history}</div>
        </div>
      </div>
    </MotionConfig>
  );
}

function CheckDetail({ check, on }: { check: ConsoleCheck; on: boolean }) {
  const level = LEVEL[check.level];
  const Icon = ICON[check.level];
  return (
    <motion.section
      animate={on ? { opacity: 1, y: 0 } : { opacity: 0, y: 4 }}
      aria-label={check.title}
      className="flex flex-1 flex-col overflow-hidden rounded-xl border bg-card"
      data-level={check.level}
      data-section={check.id}
      hidden={!on}
      id={`check-${check.id}`}
      initial={false}
      transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
    >
      <div className="flex flex-col gap-1.5 px-3 pt-3">
        <div className="flex items-center gap-2 text-muted-foreground text-xs">
          <span className={cn("flex h-5 items-center gap-1 rounded-full px-1.5 font-medium", level.pill)}>
            <Icon className="size-3" />
            {level.label}
          </span>
          {check.updated === null ? null : <span className="ms-auto tabular-nums">Updated {check.updated}</span>}
        </div>
        <h2 className="text-pretty font-medium leading-snug">{check.title}</h2>
        <p className="text-pretty text-muted-foreground text-xs">{check.description}</p>
      </div>
      {check.reasons.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-2 px-3" data-reasons>
          {check.reasons.map((reason) => (
            <li className="flex gap-2 text-pretty text-[13px] leading-5" key={reason}>
              <span aria-hidden className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", level.dot)} />
              <span>{reason}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-3 flex flex-col gap-2 border-t px-3 pt-3 pb-3 text-[13px]">{check.detail}</div>
      {check.fix ? <div className="border-t p-2">{check.fix}</div> : null}
    </motion.section>
  );
}
