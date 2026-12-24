"use client";

import { useEffect } from "react";

/**
 * Takes a one-time result such as `?base=not_started` out of the URL once the page has shown it, so a reload, Back or
 * a shared link does not show it again after the state it reported has moved on.
 */
export function DropParam({ name }: { name: string }) {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(name)) return;
    url.searchParams.delete(name);
    // Null state lets Next copy its own and move its router to the new URL, so a later refresh does not write the old one back.
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [name]);
  return null;
}
