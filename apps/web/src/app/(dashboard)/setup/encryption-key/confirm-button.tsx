"use client";

import { useState } from "react";
import { FormError } from "@/components/form-error";
import { kindError, useFormAction } from "@/components/kit/use-form-action";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { confirmKeyBackupAction, type KeyBackupState } from "./actions";

export function ConfirmKeyBackup() {
  const [requestId] = useState(() => crypto.randomUUID());
  const { form, pending, state } = useFormAction<KeyBackupState>(confirmKeyBackupAction, { kind: "idle" }, kindError, { typed: false });
  return (
    <form {...form} className="flex flex-col items-end gap-1">
      <input type="hidden" name="requestId" value={requestId} />
      <Button type="submit" className="press" disabled={pending}>
        {pending ? <Spinner /> : null}
        I&apos;ve saved it
      </Button>
      {state.kind === "error" ? <FormError className="text-xs">{state.message}</FormError> : null}
    </form>
  );
}
