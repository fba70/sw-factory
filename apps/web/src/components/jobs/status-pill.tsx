import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { StatusTone } from "./job-status";

const TONE_DOT: Readonly<Record<StatusTone, string>> = {
  primary: "bg-primary",
  warning: "bg-warning",
  info: "bg-info",
  error: "bg-destructive",
  success: "bg-success",
  secondary: "bg-muted-foreground/48",
};

export const toneDot = (tone: StatusTone) => TONE_DOT[tone];

/** A colour dot, or a spinner while work is in flight, then the label. `pill` draws devl's hairline pill around it. */
export function StatusMark({ label, dot, busy = false, title, pill = false, className }: { label: string; dot: string; busy?: boolean; title?: string | undefined; pill?: boolean; className?: string }) {
  return (
    <span title={title} className={cn("inline-flex min-w-0 shrink-0 items-center gap-1.5", pill && "h-5 rounded-full border px-2 text-[11px] text-muted-foreground", className)}>
      {busy ? <Spinner className="size-2.5 shrink-0" /> : <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dot)} />}
      <span className="truncate">{label}</span>
    </span>
  );
}
