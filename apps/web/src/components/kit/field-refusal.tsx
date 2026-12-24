"use client";

import { type RefObject, useEffect } from "react";

/**
 * A refusal that names the input it is about, by that input's `name`. `fields` holds one message per input when several
 * were refused at once, so the form can mark each and show its message under it; `field` is then the first of them.
 */
export type FieldRefusal<F extends string = string> = { kind: "error"; message: string; field?: F; fields?: Partial<Record<F, string>> };

const refusalOf = (state: { kind: string }): FieldRefusal | null => (state.kind === "error" ? (state as FieldRefusal) : null);

/** The id of the message under one input, for a refusal that names several. */
export const fieldMessageId = (messageId: string, field: string) => `${messageId}-${field}`;

/**
 * The props that tie an input to the refusal about it: `aria-invalid`, and `aria-describedby` pointing at the message.
 * `describedBy` keeps the input's own help in the description.
 */
export function refusalProps(state: { kind: string }, field: string, messageId: string, describedBy?: string) {
  const refusal = refusalOf(state);
  const own = refusal?.fields?.[field] !== undefined;
  const refused = own || refusal?.field === field;
  return {
    "aria-invalid": refused || undefined,
    "aria-describedby": [describedBy, own ? fieldMessageId(messageId, field) : refused ? messageId : null].filter(Boolean).join(" ") || undefined,
  } as const;
}

/** The message under one input, when the refusal names several. */
export function FieldMessage({ state, field, messageId }: { state: { kind: string }; field: string; messageId: string }) {
  const message = refusalOf(state)?.fields?.[field];
  return message === undefined ? null : (
    <p id={fieldMessageId(messageId, field)} className="text-pretty text-destructive-foreground text-xs">
      {message}
    </p>
  );
}

/** Moves focus to the input a fresh refusal names, so the owner lands on what to fix. */
export function useFocusRefused(form: RefObject<HTMLFormElement | null>, state: { kind: string }) {
  const field = refusalOf(state)?.field;
  useEffect(() => {
    if (!field) return;
    const input = form.current?.elements.namedItem(field);
    if (input instanceof HTMLElement) input.focus();
  }, [form, state, field]);
}
