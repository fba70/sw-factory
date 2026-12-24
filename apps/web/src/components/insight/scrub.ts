import { type RefObject, useEffect, useReducer } from "react";

/** The bucket a chart points at. A touch tap pins it, since a finger lifts and leaves at once; a mouse holds it only while it hovers. */
export interface Scrub {
  index: number | null;
  pinned: boolean;
}

export type ScrubEvent = { type: "point"; index: number; pointerType: string } | { type: "key"; index: number } | { type: "leave" } | { type: "clear" };

export const NO_SCRUB: Scrub = { index: null, pinned: false };

export function scrubReducer(state: Scrub, event: ScrubEvent): Scrub {
  switch (event.type) {
    case "point":
      return { index: event.index, pinned: event.pointerType === "touch" };
    case "key":
      return { index: event.index, pinned: false };
    case "leave":
      return state.pinned ? state : NO_SCRUB;
    case "clear":
      return NO_SCRUB;
  }
}

/** A tap outside the chart clears a pinned bucket. */
export function useScrub(ref: RefObject<HTMLElement | null>) {
  const [scrub, dispatch] = useReducer(scrubReducer, NO_SCRUB);
  useEffect(() => {
    if (!scrub.pinned) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !ref.current?.contains(e.target)) dispatch({ type: "clear" });
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [scrub.pinned, ref]);
  return [scrub, dispatch] as const;
}
