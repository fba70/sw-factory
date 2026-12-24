"use client";

import type { ProviderId } from "@factory/core";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogPopup,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { disconnect } from "../../app/(dashboard)/settings/harnesses/actions";

export function DisconnectButton({ provider, label }: { provider: ProviderId; label: string }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button variant="destructive-outline" />}>Disconnect</AlertDialogTrigger>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Disconnect {label}?</AlertDialogTitle>
          <AlertDialogDescription>The stored credential is deleted. Jobs on {label} cannot start until you connect it again.</AlertDialogDescription>
        </AlertDialogHeader>
        <form action={disconnect}>
          <input type="hidden" name="provider" value={provider} />
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" />}>Keep it</AlertDialogClose>
            <Button type="submit" variant="destructive">
              Disconnect
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
