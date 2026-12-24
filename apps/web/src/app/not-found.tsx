import { NOT_FOUND_MARK } from "@/components/ascii/art";
import { StandaloneHeading, StandalonePage } from "@/components/standalone-page";
import { NOT_FOUND_TITLE } from "@/components/not-found-copy";
import { Button } from "@/components/ui/button";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle(NOT_FOUND_TITLE);

/** Signed-out and public addresses only: everything behind sign-in gets the dashboard's 404 inside the shell. */
export default function NotFound() {
  return (
    <StandalonePage mark={NOT_FOUND_MARK}>
      <StandaloneHeading title={NOT_FOUND_TITLE}>This page does not exist, or your role cannot open it.</StandaloneHeading>
      {/* A next/link here makes Turbopack copy the link runtime into a second chunk on every dashboard page. */}
      <Button variant="outline" size="lg" className="press w-full" render={<a href="/" />}>
        Back to Home
      </Button>
    </StandalonePage>
  );
}
