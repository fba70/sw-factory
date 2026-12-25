import type { GitHubAccountLink } from "@factory/db";
import { ConfirmButton } from "@/components/kit/confirm-button";
import { ConnectionHeader } from "@/components/kit/connection";
import { CopyButton } from "@/components/kit/copy-button";
import { SettingsSection } from "@/components/kit/settings";
import { Button } from "@/components/ui/button";
import { connectGitHub, disconnectGitHub } from "./actions";

const link = "underline underline-offset-4 hover:text-foreground";

function UrlRow({ label, url }: { label: string; url: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <div className="flex min-w-0 items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md border bg-muted/40 px-2.5 py-1.5 font-mono text-xs">{url}</code>
        <CopyButton text={url} label={`Copy the ${label}`} className="shrink-0" />
      </div>
    </div>
  );
}

/** `appUrls` is given to an owner with no connection: a GitHub OAuth app has no API, so they paste its two addresses by hand. */
export function GitHubAccount({ account, notice, appUrls }: { account: GitHubAccountLink | null; notice: string | null; appUrls: { homepage: string; callback: string } | null }) {
  return (
    <SettingsSection title="GitHub account" description="It shows which GitHub user you are, so your issues and comments there count as yours. It never signs you in, and gives the factory no access to your repositories.">
      {notice ? (
        <p role="status" className="rounded-xl border bg-card px-4 py-3 text-sm">
          {notice}
        </p>
      ) : null}
      <div className="overflow-hidden rounded-xl border bg-card shadow-xs/5" data-github-account={account ? "connected" : "none"}>
        <ConnectionHeader label="GitHub" tone={account ? "on" : "off"} status={account ? `Connected as ${account.login ?? `user ${account.gitHubId}`}` : "Not connected"}>
          {account ? (
            <ConfirmButton
              action={disconnectGitHub}
              fields={{ linkId: account.linkId }}
              title="Disconnect GitHub?"
              body="Your issues and comments on GitHub no longer count as yours. You can connect again later."
              confirm="Disconnect"
              variant="outline"
              size="sm"
              aria-label="Disconnect GitHub"
            >
              Disconnect
            </ConfirmButton>
          ) : (
            <form action={connectGitHub}>
              <Button type="submit" variant="outline" size="sm">
                Connect GitHub
              </Button>
            </form>
          )}
        </ConnectionHeader>
      </div>
      {appUrls ? (
        <details className="rounded-xl border bg-card px-4 py-3 text-sm" data-oauth-app-urls>
          <summary className="cursor-pointer font-medium">First time? Point the OAuth app here</summary>
          <div className="flex flex-col gap-3 pt-3">
            <p className="text-pretty text-muted-foreground text-xs">
              GitHub sends people back only to the addresses on your OAuth app. Open it in{" "}
              <a className={link} href="https://github.com/settings/developers">
                GitHub&apos;s developer settings
              </a>
              , paste these two and save.
            </p>
            <UrlRow label="Homepage URL" url={appUrls.homepage} />
            <UrlRow label="Authorization callback URL" url={appUrls.callback} />
          </div>
        </details>
      ) : null}
    </SettingsSection>
  );
}
