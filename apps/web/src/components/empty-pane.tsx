import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The one empty state, after devl's: an icon tile, a title, one line, and an optional action. `page` fills a page or a
 * pane; `inline` sits inside a card or table. Titles name what is missing ("No jobs match"), the line says how it fills.
 */
export function EmptyPane({ icon: Icon, title, body, action, size = "page", className }: { icon: LucideIcon; title: string; body: ReactNode; action?: ReactNode; size?: "page" | "inline"; className?: string }) {
  return (
    <div className={cn("flex w-full flex-col items-center justify-center text-center", size === "page" ? "h-full flex-1 px-6 py-16" : "px-4 py-8", className)}>
      <span className="flex size-10 items-center justify-center rounded-xl border bg-card text-muted-foreground shadow-xs/5">
        <Icon className="size-5" />
      </span>
      <p className="mt-4 font-medium">{title}</p>
      <p className="mt-1 max-w-xs text-pretty text-muted-foreground text-xs">{body}</p>
      {action && <div className="mt-4 flex gap-2">{action}</div>}
    </div>
  );
}
