import { boardCard, can, setupRemaining } from "@factory/core";
import { listBoard, loadSettings, resolveActors } from "@factory/db";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { ActorNamesProvider } from "@/components/activity/actor-names";
import { ComputeRateProvider } from "@/components/compute-rate";
import { MeProvider } from "@/components/me";
import { AppShell, type SetupProgress } from "@/components/shell/app-shell";
import { SIDEBAR_COOKIE } from "@/components/shell/nav";
import { ToastProvider } from "@/components/ui/toast";
import { BoardProvider } from "../../live/board-provider";
import { requirePrincipal } from "../../principal";
import { db } from "../../services";
import { setupSteps } from "../../setup-steps";

async function setupProgress(): Promise<SetupProgress | null> {
  const required = (await setupSteps()).filter((step) => !step.optional);
  const remaining = setupRemaining(required);
  return remaining === 0 ? null : { done: required.length - remaining, total: required.length };
}

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const me = await requirePrincipal();
  const readAt = new Date();
  const cards = (await listBoard(db().db, undefined, readAt)).map((row) => boardCard(row, readAt));
  const [drivers, settings] = await Promise.all([resolveActors(db().db, [...new Set(cards.flatMap((card) => (card.driver ? [card.driver.by] : [])))]), loadSettings(db().db)]);
  const setup = can(me.role, "change_settings") ? await setupProgress() : null;
  const collapsed = (await cookies()).get(SIDEBAR_COOKIE)?.value === "collapsed";
  return (
    <ComputeRateProvider usdPerHour={settings.computeUsdPerHour}>
      <BoardProvider initial={cards} readAt={readAt.getTime()}>
        <AppShell role={me.role} login={me.login} setup={setup} defaultCollapsed={collapsed}>
          <MeProvider me={{ actor: me.actor, role: me.role }}>
            <ActorNamesProvider names={{ ...drivers, [me.actor]: me.login }}>
              <ToastProvider>{children}</ToastProvider>
            </ActorNamesProvider>
          </MeProvider>
        </AppShell>
      </BoardProvider>
    </ComputeRateProvider>
  );
}
