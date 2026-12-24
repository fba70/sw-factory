import { cn } from "@/lib/utils";

/** Static glyph art. It is decoration, so it stays out of the accessibility tree. */
export function AsciiArt({ art, className }: { art: string; className?: string }) {
  return (
    <pre aria-hidden className={cn("ascii-glyphs text-muted-foreground select-none", className)}>
      {art}
    </pre>
  );
}
