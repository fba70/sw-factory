import { RetryButton } from "@/components/error-state";
import { StandaloneHeading, StandalonePage } from "@/components/standalone-page";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle("Unavailable");

/** The proxy rewrites here, keeping the address, when it cannot read the session. It needs no database. */
export default function Unavailable() {
  return (
    <StandalonePage>
      <StandaloneHeading title="The factory is not answering">It could not check your sign-in, so it shows nothing yet. It may be restarting, or its database may be down. Try again in a moment.</StandaloneHeading>
      <RetryButton />
    </StandalonePage>
  );
}
