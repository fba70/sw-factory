import { ConnectedSource } from "@factory/core";
import { gitHubAccountOf } from "@factory/db";
import { SettingsHeader, SettingsSection } from "@/components/kit/settings";
import { settingsSection } from "@/components/settings/sections";
import { Person, RoleMark } from "@/components/members/person";
import { authConfig } from "../../../../auth";
import { gitHubNotice, oauthAppUrls } from "../../../../github-link";
import { LINK_OUTCOMES } from "../../../../identity-links/link-flow";
import { linkRows } from "../../../../identity-links/link-rows";
import { requirePrincipal } from "../../../../principal";
import { db } from "../../../../services";
import { GitHubAccount } from "./github-account";
import { LinkedAccounts, noticeOf } from "./linked-accounts";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle("Account", "Settings");

export const dynamic = "force-dynamic";

type Query = Partial<Record<"link" | "provider" | "github" | "error", string | string[]>>;

function linkNotice({ link, provider }: Query, owner: boolean): string | null {
  const outcome = LINK_OUTCOMES.find((o) => o === link);
  const parsed = ConnectedSource.safeParse(provider);
  return outcome && parsed.success ? noticeOf(outcome, parsed.data, owner) : null;
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<Query> }) {
  const me = await requirePrincipal();
  const search = await searchParams;
  const [rows, github] = await Promise.all([linkRows(db().db, me.id), gitHubAccountOf(db().db, me.id)]);
  const notice = linkNotice(search, me.role === "owner");
  const { label, description } = settingsSection("/settings/account");
  return (
    <>
      <SettingsHeader title={label} description={description} />
      <SettingsSection title="Signed in" description="You sign in with a code sent to this address.">
        <div className="flex items-center gap-3 rounded-xl border bg-card px-4 py-3">
          <Person email={me.email} note="Email" />
          <RoleMark role={me.role} />
        </div>
      </SettingsSection>
      <GitHubAccount account={github} notice={gitHubNotice(search)} appUrls={me.role === "owner" && !github ? oauthAppUrls(authConfig(process.env).baseURL) : null} />
      <LinkedAccounts rows={rows} notice={notice} owner={me.role === "owner"} />
    </>
  );
}
