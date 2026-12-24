import type { ConnectedSource } from "@factory/core";
import Link from "next/link";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ConnectionHeader, type ConnectionTone } from "@/components/kit/connection";
import { SettingsSection } from "@/components/kit/settings";
import type { LinkOutcome } from "../../../../identity-links/link-flow";
import type { LinkRow } from "../../../../identity-links/link-rows";
import { disconnectIdentity, startLinking } from "./actions";

const LABELS: Record<ConnectedSource, string> = { linear: "Linear", slack: "Slack" };

const NOTICES: Record<LinkOutcome, (label: string) => string> = {
  linked: (label) => `Your ${label} account is linked.`,
  relinked: (label) => `Your ${label} account is linked again.`,
  moved: (label) => `Your ${label} account is linked. It was linked to another factory user, who no longer acts as it.`,
  wrong_workspace: (label) => `That ${label} account is in another workspace than the one this factory is connected to. Sign in to the connected workspace and try again.`,
  bad_state: (label) => `The ${label} link expired or was started in another browser session. Start it again from here.`,
  not_connected: (label) => `${label} is not connected to this factory. Ask the owner to connect it.`,
  exchange_failed: (label) => `${label} did not confirm your account. Try again.`,
};

/** The owner is the one who connects a source, so they are told where to finish it rather than to ask themselves. */
export const noticeOf = (outcome: LinkOutcome, provider: ConnectedSource, owner = false): string =>
  outcome === "not_connected" && owner ? `${LABELS[provider]} is not connected yet. Finish it on its setup page, then link your account.` : NOTICES[outcome](LABELS[provider]);

const link = "underline underline-offset-4 hover:text-foreground";

function statusOf({ provider, connection, link: linked }: LinkRow, owner: boolean): ReactNode {
  const label = LABELS[provider];
  if (connection === "unavailable") return `The ${label} connection could not be read. Try again later.`;
  if (linked) return linked.inConnectedWorkspace ? `Linked as ${linked.displayName}` : "Linked to another workspace";
  if (connection === "linkable") return "Not linked";
  if (!owner) return `Ask the owner to connect ${label}.`;
  return (
    <>
      {label} is not connected yet.{" "}
      {/* The link names its source: every unconnected row has one, and a links list read alone must tell them apart. */}
      <Link className={link} href={`/setup/${provider}`}>
        Set up {label}
      </Link>
      .
    </>
  );
}

function toneOf({ connection, link }: LinkRow): ConnectionTone {
  if (connection === "unavailable") return "failed";
  if (link) return link.inConnectedWorkspace ? "on" : "partial";
  return "off";
}

function ProviderForm({ action, provider, label, children }: { action: (form: FormData) => Promise<void>; provider: ConnectedSource; label: string; children: string }) {
  return (
    <form action={action}>
      <input type="hidden" name="provider" value={provider} />
      <input type="hidden" name="requestId" value={crypto.randomUUID()} />
      <Button type="submit" variant="outline" size="sm" aria-label={label}>
        {children}
      </Button>
    </form>
  );
}

/** Always shown, so the Slack page's link to it lands somewhere: empty, it says what has to happen first. */
export function LinkedAccounts({ rows, notice, owner }: { rows: LinkRow[]; notice: string | null; owner: boolean }) {
  return (
    <div id="linked-accounts" className="scroll-mt-16">
      <SettingsSection title="Linked accounts" description="A linked account acts as you when you file, answer or act from that tool. It never signs you in to the factory.">
        {notice && (
          <p role="status" className="rounded-xl border bg-card px-4 py-3 text-sm">
            {notice}
          </p>
        )}
        {rows.length === 0 ? (
          <p className="rounded-xl border bg-card px-4 py-6 text-center text-muted-foreground text-sm">
            {owner ? "Nothing to link yet. Connect Slack or Linear under Integrations first." : "Nothing to link yet. The owner connects Slack or Linear first."}
          </p>
        ) : null}
        <ul aria-label="Linked accounts" className="divide-y overflow-hidden rounded-xl border bg-card shadow-xs/5 empty:hidden">
          {rows.map((row) => {
            const label = LABELS[row.provider];
            const offerLink = row.connection === "linkable" && !row.link?.inConnectedWorkspace;
            return (
              <li key={row.provider} data-provider={row.provider}>
                <ConnectionHeader label={label} tone={toneOf(row)} status={statusOf(row, owner)}>
                  {offerLink && (
                    <ProviderForm action={startLinking} provider={row.provider} label={`${row.link ? "Reconnect" : "Connect"} ${label}`}>
                      {row.link ? "Reconnect" : `Connect ${label}`}
                    </ProviderForm>
                  )}
                  {row.link && (
                    <ProviderForm action={disconnectIdentity} provider={row.provider} label={`Disconnect ${label}`}>
                      Disconnect
                    </ProviderForm>
                  )}
                </ConnectionHeader>
              </li>
            );
          })}
        </ul>
      </SettingsSection>
    </div>
  );
}
