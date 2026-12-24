import type { ReactNode } from "react";
import { SettingsShell } from "@/components/settings/settings-nav";
import { Page } from "@/components/shell/page";
import { requirePrincipal } from "../../../principal";

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const me = await requirePrincipal();
  return (
    <Page crumb={me.role === "owner" ? "Settings" : "Account"} bleed>
      <SettingsShell role={me.role}>
        {children}
      </SettingsShell>
    </Page>
  );
}
