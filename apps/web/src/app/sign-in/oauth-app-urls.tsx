import { CopyButton } from "@/components/kit/copy-button";

const link = "underline underline-offset-4 hover:text-foreground";

function UrlRow({ label, url, copyLabel }: { label: string; url: string; copyLabel: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <div className="flex min-w-0 items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md border bg-muted/40 px-2.5 py-1.5 font-mono text-xs">{url}</code>
        <CopyButton text={url} label={copyLabel} className="shrink-0" />
      </div>
    </div>
  );
}

/**
 * GitHub OAuth apps have no API, so the owner pastes these two URLs into theirs after the first deploy. Shown only until an
 * owner is bound, and it shows nothing but the two URLs, because anyone can open this page.
 */
export function OAuthAppUrls({ homepage, callback }: { homepage: string; callback: string }) {
  return (
    <section aria-labelledby="oauth-app-urls" className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-sm" data-oauth-app-urls>
      <div className="flex flex-col gap-1">
        <h2 id="oauth-app-urls" className="font-medium">
          First sign-in? Point the OAuth app here
        </h2>
        <p className="text-pretty text-muted-foreground text-xs">
          GitHub sends the sign-in back only to the URLs on your OAuth app. Open it in{" "}
          <a className={link} href="https://github.com/settings/developers">
            GitHub&apos;s developer settings
          </a>
          , paste these two URLs, save, then sign in.
        </p>
      </div>
      <UrlRow label="Homepage URL" url={homepage} copyLabel="Copy the Homepage URL" />
      <UrlRow label="Authorization callback URL" url={callback} copyLabel="Copy the Authorization callback URL" />
    </section>
  );
}
