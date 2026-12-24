"use client";

import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/**
 * The save row's line for a refusal. When the fields show their own messages, the row only counts them, in the same
 * words for one field as for several; otherwise it shows the message itself.
 */
export function rowError(state: { kind: string; message?: string; fields?: Partial<Record<string, string>> }): string | null {
  if (state.kind !== "error") return null;
  const count = Object.keys(state.fields ?? {}).length;
  if (count === 0) return state.message ?? null;
  return `Nothing was saved: ${count} ${count === 1 ? "field needs" : "fields need"} a fix.`;
}

/**
 * The one save pattern of the setup cards: status on the left, the button on the right, in the card's tinted footer.
 * `quiet` makes the button an outline, for a second form on a page that already has its primary action.
 */
export function SaveRow({ pending, error, errorId, status, label, quiet = false }: { pending: boolean; error: string | null; errorId: string; status: string | null; label: string; quiet?: boolean }) {
  return (
    <div className="flex min-h-14 flex-wrap items-center justify-end gap-3 border-t bg-muted/40 px-4 py-2">
      {error ? (
        <FormError id={errorId} className="me-auto min-w-0 flex-1 basis-60 text-pretty">
          {error}
        </FormError>
      ) : status && !pending ? (
        <p role="status" className="me-auto min-w-0 flex-1 basis-60 text-pretty text-muted-foreground text-sm">
          {status}
        </p>
      ) : null}
      <Button type="submit" variant={quiet ? "outline" : "default"} className="press" disabled={pending}>
        {pending ? <Spinner /> : null}
        {label}
      </Button>
    </div>
  );
}
