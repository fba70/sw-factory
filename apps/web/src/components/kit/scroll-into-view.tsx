"use client";

import { useEffect, useRef } from "react";

/** Scrolls its parent into view once, so feedback for a click far down a page shows where the owner looks. */
export function ScrollIntoView() {
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    anchor.current?.parentElement?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, []);
  return <span ref={anchor} hidden />;
}
