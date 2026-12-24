import { describeRefusal, OWNER_ID_SETTING, OWNER_LOGIN_SETTING, type SignInRefusal } from "@factory/core";
import type { Metadata } from "next";
import Link from "next/link";
import { StandaloneHeading, StandalonePage } from "@/components/standalone-page";
import { Button } from "@/components/ui/button";
import { pageTitle } from "@/lib/page-title";


const REFUSALS: Record<SignInRefusal["reason"], { title: string; body: string }> = {
  not_invited: {
    title: "Not invited",
    body: "This GitHub account is not invited to this factory. Ask the owner for an invite. To use a different account, sign out of GitHub first.",
  },
  invite_invalid: {
    title: "Invite link not valid",
    body: "This invite link does not admit this GitHub account. The owner may have revoked it or made a newer link, or it names another GitHub login. Ask the owner for a new link, and sign in to GitHub as the invited account.",
  },
  invite_expired: {
    title: "Invite expired",
    body: "This invite link has expired. Invite links last seven days. Ask the owner for a new link.",
  },
  owner_account_mismatch: {
    title: "Not the owner account",
    body: `This GitHub account is not the account bound as owner. If the owner renamed their GitHub account, set ${OWNER_LOGIN_SETTING} to their new login. To hand the factory to another account, also set ${OWNER_ID_SETTING} to that account's GitHub id.`,
  },
  owner_not_configured: {
    title: "No owner configured",
    body: describeRefusal({ reason: "owner_not_configured", setting: OWNER_LOGIN_SETTING }),
  },
};

const SIGN_IN_FAILED = { title: "Sign-in failed", body: "GitHub sign-in did not complete. Try again from the sign-in page." };

const isRefusal = (code: string): code is SignInRefusal["reason"] => Object.hasOwn(REFUSALS, code);

type Search = { searchParams: Promise<{ error?: string | string[] }> };

const refusalOf = async (searchParams: Search["searchParams"]) => {
  const { error } = await searchParams;
  return typeof error === "string" && isRefusal(error) ? REFUSALS[error] : SIGN_IN_FAILED;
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
