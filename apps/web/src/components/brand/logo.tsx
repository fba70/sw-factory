import { cn } from "@/lib/utils";

/** The sawtooth mark: a two-bay factory roof whose teeth read as an M, with one north-light pane in the accent. Drawn in currentColor on its 24-unit grid, cropped to the mark so it lines up with text; keep sizes whole multiples of 18 by 14. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="3 5 18 14" aria-hidden className={cn("h-7 w-9 shrink-0", className)}>
      <path d="M3 19V5l8 5h2V5l8 5v9z" className="fill-current" />
      <path d="M11 5h2v5h-2z" className="fill-primary" />
    </svg>
  );
}

/** The mark knocked out of a rounded tile on a 20-unit grid. At this size the teeth fall at 45 degrees and the pane is 2 by 4 pixels, so both stay sharp and the blue still reads. */
export function LogoTile({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden className={cn("size-5 shrink-0 text-foreground", className)}>
      <rect width="20" height="20" rx="5" className="fill-current" />
      <path d="M5 15V5l4 4h2V5l4 4v6z" className="fill-background" />
      <path d="M9 5h2v4H9z" className="fill-primary" />
    </svg>
  );
}
