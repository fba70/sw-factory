"use client";

import { ERROR_TITLE, ErrorState } from "@/components/error-state";
import { Page } from "@/components/shell/page";

/** Inside the dashboard layout, so the sidebar and live status stay while the page fails. */
export default function DashboardError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <Page title={ERROR_TITLE} width="2xl" center>
      <ErrorState error={error} retry={retry} />
    </Page>
  );
}
