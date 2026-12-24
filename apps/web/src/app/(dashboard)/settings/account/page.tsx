import { ConnectedSource } from "@factory/core";
import { headers } from "next/headers";
import { AddPasskeyForm } from "@/components/account/add-passkey-form";
import { SettingsHeader, SettingsSection } from "@/components/kit/settings";
import { LocalTime } from "@/components/local-time";
import { settingsSection } from "@/components/settings/sections";
import { Person, RoleMark } from "@/components/members/person";
import { FingerprintIcon } from "lucide-react";
import { ConfirmButton } from "@/components/kit/confirm-button";
import { auth } from "../../../../auth";
import { LINK_OUTCOMES } from "../../../../identity-links/link-flow";
import { linkRows } from "../../../../identity-links/link-rows";
import { requirePrincipal } from "../../../../principal";
import { db } from "../../../../services";
import { removePasskey } from "./actions";
import { LinkedAccounts, noticeOf } from "./linked-accounts";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle("Account", "Settings");

export const dynamic = "force-dynamic";

type Search = Promise<{ link?: string | string[]; provider?: string | string[] }>;

async function linkNotice(search: Search, owner: boolean): Promise<string | null> {
  const { link, provider } = await search;
  const outcome = LINK_OUTCOMES.find((o) => o === link);
  const parsed = ConnectedSource.safeParse(provider);
  return outcome && parsed.success ? noticeOf(outcome, parsed.data, owner) : null;
}

export default async function AccountPage({ searchParams }: { searchParams: Search }) {
  const me = await requirePrincipal();
  const passkeys = await auth().api.listPasskeys({ headers: await headers() });
  const rows = await linkRows(db().db, me.id);
  const notice = await linkNotice(searchParams, me.role === "owner");
  const { label, description } = settingsSection("/settings/account");
  return (
    <>
      <SettingsHeader title={label} description={description} />
      <SettingsSection title="Signed in" description="You sign in with this GitHub account.">
        <div className="flex items-center gap-3 rounded-xl border bg-card px-4 py-3">
          <Person login={me.login} note="GitHub login" />
          <RoleMark role={me.role} />
        </div>
      </SettingsSection>
      <SettingsSection title="Passkeys" description="Sign in without GitHub, with your fingerprint, face or a security key. A passkey stops working if you lose access to this factory.">
        <div className="overflow-hidden rounded-xl border bg-card">
          {passkeys.length === 0 ? (
            <p className="px-4 py-6 text-center text-muted-foreground text-sm">No passkeys yet.</p>
          ) : (
            <>
              <div className="hidden grid-cols-[minmax(0,1fr)_7.5rem_5.5rem] gap-4 border-b px-4 py-2.5 font-medium text-muted-foreground text-xs sm:grid">
                <span>Name</span>
                <span>Added</span>
                <span className="sr-only">Actions</span>
              </div>
              <ul aria-label="Passkeys">
                {passkeys.map((passkey) => {
                  const name = passkey.name || "Passkey";
                  const added = new Date(passkey.createdAt).toISOString();
                  return (
                    <li key={passkey.id} data-passkey={passkey.id} className="flex items-center gap-3 border-t px-4 py-3 first:border-t-0 sm:grid sm:grid-cols-[minmax(0,1fr)_7.5rem_5.5rem] sm:gap-4">
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground">
                          <FingerprintIcon className="size-4" />
                        </span>
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate font-medium text-sm">{name}</span>
                          <span className="truncate text-muted-foreground text-xs tabular-nums sm:hidden">
                            Added <LocalTime iso={added} format="date" />
                          </span>
                        </div>
                      </div>
                      <LocalTime iso={added} format="date" className="hidden text-muted-foreground text-sm tabular-nums sm:block" />
                      <div className="flex justify-end">
                        <ConfirmButton
                          action={removePasskey}
                          fields={{ id: passkey.id }}
                          title={passkey.name ? `Remove ${passkey.name}?` : "Remove this passkey?"}
                          body={passkeys.length === 1 ? "It stops signing you in at once. With no passkey left, you can only sign in with GitHub." : "It stops signing you in at once. Your other passkeys keep working."}
                          confirm="Remove"
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove ${passkey.name || "passkey"}`}
                        >
                          Remove
                        </ConfirmButton>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          <AddPasskeyForm first={passkeys.length === 0} />
        </div>
      </SettingsSection>
      <LinkedAccounts rows={rows} notice={notice} owner={me.role === "owner"} />
    </>
  );
}
