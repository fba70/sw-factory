"use client";

import { type RefObject, useEffect, useState, useSyncExternalStore } from "react";

const REDUCED = "(prefers-reduced-motion: reduce)";
const subscribe = (change: () => void) => {
  const query = window.matchMedia(REDUCED);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
};
const prefersReduced = () => window.matchMedia(REDUCED).matches;
const onServer = () => true;

/**
 * A frame counter at `fps` that runs only while `target` is on screen, so a hidden tab or a
 * kept-mounted hidden panel does no work. It holds `still` on the server, before hydration,
 * and under reduced motion.
 */
export function useFrame(fps: number, still: number, target: RefObject<Element | null>): number {
  const reduced = useSyncExternalStore(subscribe, prefersReduced, onServer);
  const [visible, setVisible] = useState(false);
  const [frame, setFrame] = useState(still);
  useEffect(() => {
    const element = target.current;
    if (reduced || !element) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? false));
    observer.observe(element);
    return () => observer.disconnect();
  }, [target, reduced]);
  useEffect(() => {
    if (reduced || !visible) return;
    let request = 0;
    let shown = still;
    const start = performance.now();
    const tick = (now: number) => {
      const next = still + Math.floor(((now - start) * fps) / 1000);
      if (next !== shown) {
        shown = next;
        setFrame(next);
      }
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [fps, still, reduced, visible]);
  return reduced ? still : frame;
}
