"use client";

import { RotateCwIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/** Asks the server for the page again in place, keeping scroll and focus, for a read that failed on the server. */
export function RefreshButton({ children = "Try again" }: { children?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button type="button" variant="outline" className="press" disabled={pending} onClick={() => start(() => router.refresh())}>
      {pending ? <Spinner /> : <RotateCwIcon />}
      {children}
    </Button>
  );
}
