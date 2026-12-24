"use client";

import { ERROR_TITLE, ErrorState } from "@/components/error-state";
import { StandaloneHeading, StandalonePage } from "@/components/standalone-page";

/** For the pages outside the dashboard: sign-in and the invite landing. */
export default function RootError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <StandalonePage>
      <StandaloneHeading title={ERROR_TITLE} />
      <ErrorState error={error} retry={retry} />
    </StandalonePage>
  );
}
