import { gatewayKeyOf } from "@factory/core";
import { listConnections, loadSettingsRevision } from "@factory/db";
import { SettingsHeader } from "@/components/kit/settings";
import { settingsSection } from "@/components/settings/sections";
import { SettingsForm } from "@/components/settings/settings-form";
import { requireCan } from "../../../principal";
import { db } from "../../../services";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle("General", "Settings");

export const dynamic = "force-dynamic";

export default async function GeneralSettingsPage() {
  await requireCan("change_settings");
  const [{ settings, revision }, connections] = await Promise.all([loadSettingsRevision(db().db), listConnections(db().db)]);
  const { label, description } = settingsSection("/settings");
  return (
    <>
      <SettingsHeader title={label} description={description} />
      <SettingsForm settings={settings} revision={revision} connected={Object.fromEntries(connections.map((row) => [row.provider, row.method]))} gatewayReady={gatewayKeyOf(process.env) !== null} />
    </>
  );
}
