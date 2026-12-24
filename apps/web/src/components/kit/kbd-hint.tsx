import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { keyLabel, type Shortcut } from "../palette/shortcuts";

/** A footer hint such as `J K move`: a registered shortcut's keys, then its hint word (or `label`). */
export function KbdHint({ shortcut, label = shortcut.hint ?? shortcut.label, className }: { shortcut: Shortcut; label?: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-muted-foreground text-xs", className)}>
      <KbdGroup>
        {shortcut.keys.map((key) => (
          <Kbd key={key}>{keyLabel(key, "other")}</Kbd>
        ))}
      </KbdGroup>
      {label}
    </span>
  );
}
