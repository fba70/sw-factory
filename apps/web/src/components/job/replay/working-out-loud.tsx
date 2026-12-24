"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { formatDuration } from "@/live/format";
import { cn } from "@/lib/utils";

// Stays false until mounted so the server render and the first client render match.
function useSafeReducedMotion() {
  const prefers = useReducedMotion();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted && !!prefers;
}

const easeOut = [0.23, 1, 0.32, 1] as const;

/** The time since `since`, ticking each second while `target` is on screen and holding still off screen. */
function useTicking(since: number, target: RefObject<Element | null>): number | null {
  const [now, setNow] = useState<number | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = target.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? false));
    observer.observe(element);
    return () => observer.disconnect();
  }, [target]);
  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible]);
  return now === null ? null : Math.max(now - since, 0);
}

function Clock({ since }: { since: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const ms = useTicking(since, ref);
  return (
    <span ref={ref} data-tick aria-hidden className="min-w-[5ch] text-end text-xs text-muted-foreground tabular-nums">
      {ms === null ? "" : formatDuration(ms)}
    </span>
  );
}

/**
 * devl's working-out-loud header for the running turn: a pulse, what the agent is doing, the step it is on and a ticking clock.
 * Only the title is announced; the step and the clock change too often for a live region.
 */
export function WorkingOutLoud({ title, step, since, className }: { title: string; step: string | null; since: number | null; className?: string }) {
  const reduce = useSafeReducedMotion();
  return (
    <div className={cn("flex w-full max-w-md items-center gap-3 rounded-xl border bg-card px-4 py-3 text-sm shadow-xs/5", className)}>
      <PulseDot />
      <span className="min-w-0 flex-1">
        <span className="relative block h-5 overflow-hidden font-medium">
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              animate={{ y: 0, opacity: 1, filter: "blur(0px)" }}
              className="block truncate"
              exit={{ y: -12, opacity: 0, filter: "blur(2px)" }}
              initial={{ y: 12, opacity: 0, filter: "blur(2px)" }}
              key={title}
              transition={{ duration: reduce ? 0 : 0.25, ease: easeOut }}
            >
              {title}
            </motion.span>
          </AnimatePresence>
        </span>
        {step ? (
          <span aria-hidden className="block truncate text-xs text-muted-foreground">
            {step}
          </span>
        ) : null}
      </span>
      {since === null ? null : <Clock since={since} />}
    </div>
  );
}

function PulseDot() {
  const reduce = useSafeReducedMotion();
  return (
    <span aria-hidden className="relative grid size-8 shrink-0 place-items-center rounded-full bg-muted">
      {!reduce && (
        <motion.span
          animate={{ scale: [1, 1.9], opacity: [0.5, 0] }}
          className="absolute inset-1 rounded-full bg-info/40"
          transition={{ duration: 1.6, repeat: Number.POSITIVE_INFINITY, ease: "easeOut" }}
        />
      )}
      <span className="size-2.5 rounded-full bg-info" />
    </span>
  );
}
