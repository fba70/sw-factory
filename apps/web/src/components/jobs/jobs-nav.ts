import type { JobId } from "@factory/core";
import type { MouseEvent } from "react";
import type { ListItemProps } from "@/components/kit/use-list-keys";

/** How a list row or board card opens its job in the side panel and shows the keyboard's place. */
export interface JobsNav {
  selected: JobId | null;
  open: (id: JobId) => void;
  itemProps: (id: JobId) => ListItemProps;
}

/** A plain click opens the panel; a modified or middle click keeps the link's own job page. */
export function openOnPlainClick(event: MouseEvent, open: () => void) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  open();
}
