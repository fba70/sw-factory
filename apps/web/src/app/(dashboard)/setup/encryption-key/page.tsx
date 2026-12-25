import { keyBackupConfirmedAt } from "@factory/db";
import { ConnectionCard, ConnectionHeader } from "@/components/kit/connection";
import { LocalTime } from "@/components/local-time";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { pageTitle } from "@/lib/page-title";
import { requireCan } from "../../../../principal";
import { db } from "../../../../services";
import { ConfirmKeyBackup } from "./confirm-button";

export const metadata = pageTitle("Encryption key", "Setup");

export const dynamic = "force-dynamic";

const link = "underline underline-offset-4 hover:text-foreground";

/** Says where the key lives and records the owner's word that they saved it. It never reads or shows the key. */
export default async function EncryptionKeySetup() {
  await requireCan("change_settings");
  const confirmedAt = await keyBackupConfirmedAt(db().db);
  return (
    <Page
      parent={{ href: "/setup", label: "Setup" }}
      width="2xl"
      crumb="Encryption key"
      actions={
        <Badge variant={confirmedAt ? "success" : "outline"} data-key-backup={confirmedAt ? "confirmed" : "none"}>
          {confirmedAt ? "Backed up" : "Not backed up"}
        </Badge>
      }
    >
      <h1 className="sr-only">Back up the encryption key</h1>
      <p className="text-pretty text-muted-foreground text-sm">
        The factory seals provider credentials, the GitHub App&apos;s keys, repository secrets and the Slack and Linear connections with one key. You set it for the deployment, which may hold the only copy.
      </p>
      <ConnectionCard
        data-key-backup-card
        header={
          <ConnectionHeader heading="h2" label={<span className="font-mono text-[13px]">FACTORY_ENCRYPTION_KEY</span>} mark="Key" tone={confirmedAt ? "on" : "partial"} status={confirmedAt ? <>Saved in a second place, confirmed <LocalTime iso={confirmedAt.toISOString()} /></> : "Only the deployment holds it"}>
            {confirmedAt ? null : <ConfirmKeyBackup />}
          </ConnectionHeader>
        }
        footer="The factory never shows the key. This page only records that you saved it."
      >
        <ol className="flex list-decimal flex-col gap-1.5 ps-5 text-sm">
          <li>
            On{" "}
            <a className={link} href="https://vercel.com/dashboard">
              Vercel
            </a>
            , open the project, then Settings and Environment Variables.
          </li>
          <li>
            Reveal the <code className="font-mono text-xs">FACTORY_ENCRYPTION_KEY</code> value and copy it into your password manager.
          </li>
          <li>Come back here and press I&apos;ve saved it.</li>
        </ol>
        <p className="text-pretty text-sm">
          Why it matters: if the project is deleted or the value is lost, nothing sealed can be opened again. You would reconnect every harness, recreate the GitHub App and enter every repository secret again.
        </p>
      </ConnectionCard>
    </Page>
  );
}
