import { StandaloneHeading, StandalonePage } from "@/components/standalone-page";
import { pageTitle } from "@/lib/page-title";
import { returnPath } from "@/lib/return-path";
import { SignInForm } from "./sign-in-form";

export const metadata = pageTitle("Sign in");

export const dynamic = "force-dynamic";

export default async function SignIn({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const next = returnPath((await searchParams).next);
  return (
    <StandalonePage>
      <StandaloneHeading title="Sign in to Marshal Factory">Coding agents run each of your team&apos;s jobs in a cloud sandbox and hand back a PR.</StandaloneHeading>
      <SignInForm next={next} />
      <p className="text-faint-foreground text-xs">Only the owner and invited members can sign in.</p>
    </StandalonePage>
  );
}
