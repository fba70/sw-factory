"use client";

import { useEffect } from "react";
import { JOBS_LAYOUT_COOKIE, writePref } from "./jobs-prefs";
import type { JobsLayout } from "./jobs-url";

/** Every route to a layout (the switch, the palette, a shared link) lands here, so the one on screen is the one remembered. */
export function RememberJobsLayout({ layout }: { layout: JobsLayout }) {
  useEffect(() => writePref(JOBS_LAYOUT_COOKIE, layout), [layout]);
  return null;
}
