"use client";

import type { Role } from "@factory/core";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { type ReactNode, useMemo, useTransition } from "react";
import { signOut } from "@/app/actions";
import { useBoard } from "../../live/board-provider";
import { focusComposer } from "./composer";
import { actionItems, goToItems, jobItems, type PaletteAction } from "./items";
import { PaletteLayers } from "./palette";

interface PaletteProviderProps {
  role: Role;
  setupDone: boolean;
  collapsed: boolean;
  onToggleSidebar: () => void;
  children: ReactNode;
}

export function PaletteProvider({ role, setupDone, collapsed, onToggleSidebar, children }: PaletteProviderProps) {
  const router = useRouter();
  const pathname = usePathname();
  const { cards } = useBoard();
  const { resolvedTheme, setTheme } = useTheme();
  const [, startTransition] = useTransition();
  const dark = resolvedTheme === "dark";

  const pages = useMemo(() => goToItems(role, setupDone), [role, setupDone]);
  const jobs = useMemo(() => jobItems(cards), [cards]);
  const actions = useMemo(() => actionItems({ dark, collapsed }), [dark, collapsed]);
  const sources = useMemo(() => ({ pages, jobs, actions }), [pages, jobs, actions]);

  const act = (action: Exclude<PaletteAction, "shortcuts">) => {
    switch (action) {
      case "new-job":
        if (pathname !== "/") router.push("/");
        requestAnimationFrame(focusComposer);
        return;
      case "toggle-theme":
        setTheme(dark ? "light" : "dark");
        return;
      case "toggle-sidebar":
        onToggleSidebar();
        return;
      case "sign-out":
        startTransition(() => signOut());
        return;
    }
  };

  return (
    <PaletteLayers sources={sources} navigate={(href) => router.push(href)} act={act}>
      {children}
    </PaletteLayers>
  );
}
