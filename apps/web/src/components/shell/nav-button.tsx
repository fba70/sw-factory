"use client";

import { MenuIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useShell } from "./app-shell";

export function NavButton() {
  const { openNav } = useShell();
  return (
    <Button aria-label="Open navigation" className="md:hidden" onClick={openNav} size="icon-sm" variant="ghost">
      <MenuIcon />
    </Button>
  );
}
