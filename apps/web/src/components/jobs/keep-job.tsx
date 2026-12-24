"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { ComponentProps } from "react";
import { KbdHint } from "@/components/kit/kbd-hint";
import { KEYS } from "@/components/palette/shortcuts";
import { jobsHref } from "./jobs-url";

/**
 * The panel changes `?job=` in the browser without a server render, so the server's links and the filter form
 * read the open job from the live URL instead of from the request that rendered them.
 */
export function JobsLink({ href, ...props }: Omit<ComponentProps<typeof Link>, "href"> & { href: string }) {
  const job = useSearchParams().get("job");
  const [, query = ""] = href.split("?");
  return <Link {...props} href={jobsHref(new URLSearchParams(query), { job })} />;
}

export function OpenJobField() {
  const job = useSearchParams().get("job");
  return job ? <input type="hidden" name="job" value={job} /> : null;
}

export function OpenJobHints() {
  if (!useSearchParams().get("job")) return null;
  return (
    <>
      <KbdHint shortcut={KEYS.jobs.close} />
      <KbdHint shortcut={KEYS.jobs.fullScreen} />
    </>
  );
}
