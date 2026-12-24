"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Re-reads the page every few seconds while `active`, for a state a workflow task settles in the background (a key being
 * checked, a recipe being read), so the owner never has to reload. It stops after `forMs`, since a task that never
 * reports back should not poll forever.
 */
export function LiveRefresh({ active, everyMs = 3_000, forMs = 120_000 }: { active: boolean; everyMs?: number; forMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > forMs) clearInterval(timer);
      else router.refresh();
    }, everyMs);
    return () => clearInterval(timer);
  }, [active, everyMs, forMs, router]);
  return null;
}
