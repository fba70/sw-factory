import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The sticky `Files changed` bar under the tab bar. It sticks below the page's own sticky header, which `--review-top` measures. */
export function ReviewToolbar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("sticky top-[var(--review-top,0px)] z-20 flex h-11 shrink-0 items-center gap-2 border-b bg-background px-3 @3xl:px-4", className)}>{children}</div>;
}

/** The base the work tree is read against, in the toolbar. */
export function ReviewBase({ base }: { base: string }) {
  return (
    <span className="hidden items-center gap-1 font-mono text-xs text-muted-foreground @3xl:flex">
      <span className="font-sans">against</span>
      <span className="rounded-md bg-muted px-1.5 py-0.5 text-foreground">{base.slice(0, 7)}</span>
    </span>
  );
}
