import { CheckIcon } from "lucide-react";
import { RefreshButton } from "@/components/kit/refresh-button";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";

/** A GitHub call that failed: what could not be read in a sentence, the raw reason muted below it, and Try again. */
export function Unreachable({ what, error }: { what: string; error: string }) {
  return (
    <Alert variant="error">
      <AlertDescription>
        <p>{what}</p>
        <p className="text-muted-foreground text-xs">Details: {error}</p>
      </AlertDescription>
      <AlertAction>
        <RefreshButton />
      </AlertAction>
    </Alert>
  );
}

/** A checklist mark: a tinted check when the item holds, a dashed ring while it is still to do. */
export function CheckMark({ ok }: { ok: boolean }) {
  return ok ? (
    <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-full bg-success/12 text-success-foreground">
      <CheckIcon className="size-2.5" />
    </span>
  ) : (
    <span aria-hidden className="size-4 shrink-0 rounded-full border border-warning/60 border-dashed" />
  );
}
