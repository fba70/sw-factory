import { ConnectionCard, ConnectionHeader } from "@/components/kit/connection";
import { LocalTime } from "@/components/local-time";
import { CheckMark, Unreachable } from "@/components/setup/setup-marks";
import type { RecentDelivery } from "@factory/db";
import { missingEvents, REQUIRED_APP_CONFIG, webhookUrl } from "@factory/github";
import type { HookState } from "../../../../github/hook-state";
import { WebhookButton, WebhookResult, WebhookRun } from "./webhook-button";
import { WEBHOOK_BUTTON } from "./webhook-copy";

export interface WebhookView {
  origin: string;
  slug: string;
  secretStored: boolean;
  events: readonly string[] | null;
  hook: HookState;
  /** The App's first signed delivery. It outlives retention, which prunes `deliveries`. */
  firstDeliveryAt: Date | null;
  deliveries: readonly RecentDelivery[];
}

const link = "underline underline-offset-4 hover:text-foreground";

/** Whether GitHub's deliveries reach the factory: one has ever arrived, the App holds a secret and none has yet, or it holds none. */
type WebhookHealth = "working" | "waiting" | "no_secret";

const STATUS: Record<WebhookHealth, string> = { working: "Working: deliveries arrive signed", waiting: "Waiting for the first delivery", no_secret: "No secret yet" };

export function WebhookSection({ origin, slug, secretStored, events, hook, firstDeliveryAt, deliveries }: WebhookView) {
  const url = webhookUrl(origin);
  const missing = events ? missingEvents(events) : null;
  const settings = `https://github.com/settings/apps/${encodeURIComponent(slug)}`;
  const health: WebhookHealth = !secretStored ? "no_secret" : firstDeliveryAt !== null ? "working" : "waiting";
  const tone = health === "no_secret" ? "off" : health === "working" && hook.kind !== "missing" && hook.kind !== "elsewhere" && missing?.length === 0 ? "on" : "partial";
  return (
    <WebhookRun>
    <ConnectionCard
      data-webhook={secretStored ? "configured" : "unconfigured"}
      data-webhook-health={health}
      header={
        <ConnectionHeader heading="h2" label="Webhook" mark="Webhook" tone={tone} status={STATUS[health]}>
          <WebhookButton secretStored={secretStored} />
        </ConnectionHeader>
      }
      footer="A delivery only tells the factory to read sooner: it polls GitHub either way."
    >
      <div className="flex flex-col gap-1 text-sm">
        <p className="flex flex-wrap items-center gap-2" data-secret={secretStored ? "present" : "missing"}>
          <span className="text-muted-foreground">URL</span>
          <code className="break-all font-mono text-xs">{url}</code>
        </p>
        <p className="text-pretty text-muted-foreground text-xs">
          {secretStored
            ? `GitHub created the App with this URL and a secret it generated, and signs every delivery with it. ${WEBHOOK_BUTTON} is a repair: it seals a new secret and points the App's webhook back at this URL.`
            : `The App holds no webhook secret, so the factory refuses its deliveries. ${WEBHOOK_BUTTON} seals a secret and points the App's webhook at this URL.`}
        </p>
        <WebhookResult />
      </div>
      {hook.kind === "missing" && (
        <p className="rounded-lg bg-warning/8 px-3 py-2 text-sm text-warning-foreground" data-hook="missing" role="status">
          The App has no webhook yet. In the{" "}
          <a className={link} href={settings}>
            App&apos;s settings
          </a>{" "}
          set the Webhook URL to the URL above, tick Active, save, then press {WEBHOOK_BUTTON}.
        </p>
      )}
      {hook.kind === "elsewhere" && (
        <p className="text-sm" data-hook="elsewhere">
          GitHub sends this App&apos;s deliveries to <span className="break-all">{hook.url || "no URL"}</span>. Press {WEBHOOK_BUTTON} to point it here.
        </p>
      )}
      {hook.kind === "unknown" && (
        <div data-hook="unknown">
          <Unreachable what="Could not read the App's webhook from GitHub." error={hook.error} />
        </div>
      )}
      {health === "waiting" && hook.kind !== "missing" && hook.kind !== "elsewhere" ? (
        <div className="flex flex-col gap-1 rounded-lg bg-muted/50 px-3 py-2 text-sm" data-webhook-waiting>
          <p>Waiting for the first delivery. GitHub sends one on the next push or pull request event in a repository the App is installed on, and on the install itself.</p>
          <p className="text-pretty text-muted-foreground text-xs">
            If none ever arrives, check that <strong className="font-medium">Active</strong> is ticked under Webhook in the{" "}
            <a className={link} href={settings}>
              App&apos;s settings
            </a>
            , then press {WEBHOOK_BUTTON}.
          </p>
        </div>
      ) : null}
      <div className="flex flex-col gap-2">
        <h3 className="font-medium text-sm">Events</h3>
        <ul className="flex flex-col gap-1 text-sm">
          {missing === null ? (
            <li data-event-state="unknown" className="flex items-center gap-2 text-muted-foreground">
              <CheckMark ok={false} />
              Could not read which events the App subscribes to.
            </li>
          ) : (
            REQUIRED_APP_CONFIG.events.map((event) => {
              const state = missing.includes(event) ? "missing" : "present";
              return (
                <li key={event} data-event={event} data-state={state} className="flex items-center gap-2">
                  <CheckMark ok={state === "present"} />
                  <span className={state === "present" ? "text-muted-foreground" : undefined}>
                    {state === "present" ? "Subscribed to" : "Subscribe to"} <code className="font-mono text-xs">{event}</code>
                  </span>
                </li>
              );
            })
          )}
        </ul>
        {missing && missing.length > 0 && (
          <p className="text-sm">
            Subscribe {missing.length === 1 ? "it" : "them"} under{" "}
            <a className={link} href={`${settings}/permissions`}>
              Permissions & events
            </a>
            , then save.
          </p>
        )}
      </div>
      <Deliveries deliveries={deliveries} />
    </ConnectionCard>
    </WebhookRun>
  );
}

function Deliveries({ deliveries }: { deliveries: readonly RecentDelivery[] }) {
  if (deliveries.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-medium text-sm">{deliveries.length === 1 ? "Last delivery" : `Last ${deliveries.length} deliveries`}</h3>
      <ol className="flex flex-col divide-y overflow-hidden rounded-lg border bg-background" data-deliveries={deliveries.length}>
        {deliveries.map((d) => (
          <li key={d.id} className="flex flex-col gap-0.5 px-3 py-2 text-sm" data-delivery={d.id} data-status="202" data-ms={d.ms ?? ""}>
            <span className="flex flex-wrap items-baseline gap-x-2">
              <code className="font-mono text-xs">{d.event}</code>
              <span className="text-muted-foreground tabular-nums">
                202 in {d.ms === null ? "?" : `${d.ms} ms`}, {d.verdict}
              </span>
            </span>
            <span className="flex flex-wrap gap-x-2 text-muted-foreground text-xs">
              <code className="break-all font-mono">{d.id}</code>
              <LocalTime iso={d.at.toISOString()} />
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
