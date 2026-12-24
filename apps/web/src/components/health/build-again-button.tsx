"use client";

import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";

/** While the start is on its way the button says so and takes no second press, so one click sends one start. */
export function BuildAgainButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="outline" size="sm" disabled={pending} aria-busy={pending || undefined}>
      {pending ? "Starting…" : "Build again"}
    </Button>
  );
}
