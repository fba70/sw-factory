import type { Stage } from "@factory/core";
import { STAGE_META } from "@/components/board/stage-meta";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export function StageBadge({ stage }: { stage: Stage }) {
  return (
    <Badge variant="outline">
      <span aria-hidden className={cn("size-1.5 rounded-full", STAGE_META[stage].dot)} />
      {STAGE_META[stage].label}
    </Badge>
  );
}
