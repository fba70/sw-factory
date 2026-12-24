import { Children, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export type StatTone = "default" | "accent";

const TONE_CLASS: Record<StatTone, string> = {
  default: "",
  accent: "text-primary-text",
};

export function Stat({ label, value, hint, tone = "default" }: { label: string; value: ReactNode; hint?: ReactNode; tone?: StatTone }) {
  return (
    <div className="min-w-0 bg-background px-4 py-3.5" data-tone={tone}>
      <dt className="truncate text-muted-foreground text-xs">{label}</dt>
      <dd className={cn("mt-0.5 truncate font-semibold text-xl tabular-nums tracking-tight", TONE_CLASS[tone])}>{value}</dd>
      {hint !== undefined && hint !== null && hint !== false && <dd className="mt-0.5 truncate text-faint-foreground text-xs tabular-nums">{hint}</dd>}
    </div>
  );
}

// Static strings so Tailwind sees every class it must generate.
const WIDE_COLUMNS = {
  1: "@2xl:grid-cols-1",
  2: "@2xl:grid-cols-2",
  3: "@2xl:grid-cols-3",
  4: "@2xl:grid-cols-4",
  5: "@2xl:grid-cols-5",
  6: "@2xl:grid-cols-6",
} as const;

type WideColumns = keyof typeof WIDE_COLUMNS;

function wideColumns(count: number): WideColumns {
  return Math.min(Math.max(count, 1), 6) as WideColumns;
}

/** A hairline grid of `Stat`s: two columns in a narrow container, one row of up to six in a wide one. */
export function StatsStrip({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  const count = Children.toArray(children).length;
  return (
    <div className={cn("@container border-y", className)}>
      <dl
        aria-label={label}
        className={cn(
          "grid grid-cols-2 gap-px bg-border",
          "[&>:last-child:nth-child(odd)]:col-span-2 @2xl:[&>:last-child:nth-child(odd)]:col-span-1",
          WIDE_COLUMNS[wideColumns(count)],
        )}
      >
        {children}
      </dl>
    </div>
  );
}
