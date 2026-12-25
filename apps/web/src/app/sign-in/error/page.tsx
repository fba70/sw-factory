import { describeRefusal, OWNER_EMAIL_SETTING, type SignInRefusal } from "@factory/core";
import type { Metadata } from "next";
import Link from "next/link";
import { StandaloneHeading, StandalonePage } from "@/components/standalone-page";
import { Button } from "@/components/ui/button";
import { pageTitle } from "@/lib/page-title";
import { isRefusalReason } from "../../../auth";

const TITLES: Record<SignInRefusal["reason"], string> = { not_invited: "Not invited", invite_expired: "Invite expired", owner_not_configured: "No owner configured" };

const SIGN_IN_FAILED = { title: "Sign-in failed", body: "Sign-in did not complete. Try again from the sign-in page." };

type Search = { searchParams: Promise<{ error?: string | string[] }> };

const refusalOf = async (searchParams: Search["searchParams"]) => {
  const { error } = await searchParams;
  if (!isRefusalReason(error)) return SIGN_IN_FAILED;
  const refusal: SignInRefusal = error === "owner_not_configured" ? { reason: error, setting: OWNER_EMAIL_SETTING } : { reason: error };
  return { title: TITLES[error], body: describeRefusal(refusal) };
};

/** The tab says what the heading says. */
export async function generateMetadata({ searchParams }: Search): Promise<Metadata> {
  return pageTitle((await refusalOf(searchParams)).title);
}

export default async function SignInError({ searchParams }: Search) {
  const { title, body } = await refusalOf(searchParams);
  return (
    <StandalonePage>
      <StandaloneHeading title={title}>{body}</StandaloneHeading>
      <Button variant="outline" size="lg" className="press w-full" render={<Link href="/sign-in" />}>
        Back to sign-in
      </Button>
    </StandalonePage>
  );
}
