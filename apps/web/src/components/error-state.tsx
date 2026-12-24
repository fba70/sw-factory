"use client";

import { RotateCwIcon } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { documentTitle } from "@/lib/page-title";

export const ERROR_TITLE = "Something went wrong";

/** Server errors reach the client with only a digest, the id to search the server log for. */
const digestOf = (error: unknown) => (error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null);

/** Reloads the address in the bar, which is the page that failed even when the proxy rewrote it. */
export function RetryButton() {
  return (
    <Button onClick={() => window.location.reload()} className="press w-fit">
      <RotateCwIcon />
      Try again
    </Button>
  );
}

/** The body of every error boundary: what happened, Try again, and a way out. The boundary supplies the frame around it. */
export function ErrorState({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = digestOf(error);
  return (
    <div role="alert" className="flex flex-col gap-4">
      <title>{documentTitle(ERROR_TITLE)}</title>
      <p className="text-sm text-pretty text-muted-foreground">This page could not load. The factory may be restarting, or the connection dropped. Try again in a moment.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={retry} className="press">
          <RotateCwIcon />
          Try again
        </Button>
        {/* A plain link reloads the whole app, which also recovers a broken client. */}
        <Button variant="outline" className="press" render={<a href="/" />}>
          Back to Home
        </Button>
      </div>
      {digest ? <p className="font-mono text-xs text-muted-foreground">Error {digest}</p> : null}
    </div>
  );
}
