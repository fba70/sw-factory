"use client";

import { useLinkStatus } from "next/link";

/**
 * A thin accent bar along the bottom of a nav link while its page loads. A loading.tsx would give the same feedback, but
 * its Suspense boundary sends the 200 before a page can call notFound(), so a page a role cannot open would stop answering 404.
 */
export function NavPending() {
  const { pending } = useLinkStatus();
  return <span aria-hidden data-nav-pending={pending || undefined} className={pending ? "nav-pending absolute inset-x-2.5 bottom-0 h-0.5 rounded-full bg-primary" : "hidden"} />;
}
