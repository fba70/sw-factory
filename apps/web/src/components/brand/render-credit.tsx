import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { RENDER_URL, RenderLogo } from "./render-logo";

/** Render's mark and a line of text that names Render, linked to render.com. Quiet by default: it takes the muted text colour around it. */
export function RenderCredit({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <a
      href={RENDER_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={cn("inline-flex min-h-6 items-center gap-1.5 rounded-sm outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring", className)}
    >
      <RenderLogo aria-hidden className="size-3" />
      <span>{children}</span>
    </a>
  );
}
