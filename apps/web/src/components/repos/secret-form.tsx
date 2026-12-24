"use client";

import { NEW_SECRET_NAME_MAX } from "@factory/core";
import { CheckIcon } from "lucide-react";
import { createContext, type ReactNode, startTransition, use, useEffect, useId, useRef, useState } from "react";
import { FormError } from "@/components/form-error";
import { refusalProps, useFocusRefused } from "@/components/kit/field-refusal";
import { kindError, useFormAction } from "@/components/kit/use-form-action";
import { AlertDialog, AlertDialogClose, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogPopup, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { type DeleteSecretState, deleteSecret, type SecretChecksState, type SecretState, saveSecret, setSecretChecks } from "../../app/(dashboard)/repos/actions";

const IDLE = { kind: "idle" } as const;

function Done({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} role="status" className="flex items-start gap-1.5 text-pretty text-success-foreground text-xs">
      <CheckIcon aria-hidden className="mt-px size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/**
 * A deleted secret's row leaves the list, and its Delete button with it, so the section says what happened and takes
 * focus in its place. `count` tells two notes with the same text apart.
 */
const Notes = createContext<{ note: { text: string; count: number } | null; show: (text: string) => void }>({ note: null, show: () => {} });

export function SecretNotes({ children }: { children: ReactNode }) {
  const [note, setNote] = useState<{ text: string; count: number } | null>(null);
  return <Notes value={{ note, show: (text) => setNote((current) => ({ text, count: (current?.count ?? 0) + 1 })) }}>{children}</Notes>;
}

export function SecretNote() {
  const { note } = use(Notes);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (note) ref.current?.focus();
  }, [note]);
  return note ? (
    <div ref={ref} tabIndex={-1} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Done>{note.text}</Done>
    </div>
  ) : null;
}

/**
 * Saves one secret, or a new one when `name` is null. The result shows under the inputs, and the page stays where it
 * is. A refusal marks the field it names and keeps what was typed; a save empties the inputs, which are read-only while it
 * runs so nothing typed then is lost. Typing again clears either result.
 */
/** `save` is the server action; a test passes a fake. */
export function SecretForm({ repo, name, save = saveSecret }: { repo: string; name: string | null; save?: typeof saveSecret }) {
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [cleared, setCleared] = useState<SecretState | null>(null);
  const { state: sent, pending, form } = useFormAction<SecretState>(
    async (previous, data) => {
      const result = await save(previous, data);
      setRequestId(crypto.randomUUID());
      if (result.kind === "saved") formRef.current?.reset();
      return result;
    },
    IDLE,
    kindError,
  );
  const state: SecretState = sent === cleared ? IDLE : sent;
  useFocusRefused(formRef, state);
  const label = name ?? "a new secret";
  const errorId = `${id}-error`;
  return (
    <form
      ref={formRef}
      {...form}
      onSubmit={(event) => {
        if (pending) event.preventDefault();
        else form.onSubmit(event);
      }}
      onInput={() => setCleared(sent)}
      className="flex flex-col gap-1.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="repo" value={repo} />
        <input type="hidden" name="requestId" value={requestId} />
        {name ? (
          <input type="hidden" name="name" value={name} />
        ) : (
          <Input
            name="name"
            required
            pattern="[A-Za-z_][A-Za-z0-9_]*"
            maxLength={NEW_SECRET_NAME_MAX}
            autoComplete="off"
            spellCheck={false}
            placeholder="NAME"
            aria-label={`Name of a new secret of ${repo}`}
            className="h-8 w-48 font-mono text-xs"
            readOnly={pending}
            {...refusalProps(state, "name", errorId)}
          />
        )}
        <Input
          name="value"
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          placeholder="Value"
          aria-label={`Value of ${label} of ${repo}`}
          className="h-8 w-56 font-mono text-xs"
          readOnly={pending}
          {...refusalProps(state, "value", errorId)}
        />
        {/* aria-busy, not disabled: a disabled button drops focus to the page, and focus stays on Save through a save. */}
        <Button type="submit" variant="outline" size="sm" className="press aria-busy:opacity-64" aria-busy={pending || undefined} aria-label={`Save ${label} of ${repo}`}>
          {pending ? <Spinner /> : null}
          Save
        </Button>
      </div>
      {state.kind === "error" ? (
        <p id={errorId} role="alert" className="text-pretty text-destructive-foreground text-xs">
          {state.message}
        </p>
      ) : state.kind === "saved" ? (
        <Done>{state.message}</Done>
      ) : null}
    </form>
  );
}

/** Asks before it deletes. The section's note says what happened, since the row may leave the list. */
export function DeleteSecretButton({ repo, name }: { repo: string; name: string }) {
  const { show } = use(Notes);
  const [open, setOpen] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const { state, pending, form } = useFormAction<DeleteSecretState>(
    async (previous, data) => {
      const result = await deleteSecret(previous, data);
      setRequestId(crypto.randomUUID());
      if (result.kind === "deleted") show(result.message);
      return result;
    },
    IDLE,
    kindError,
    { typed: false },
  );
  return (
    <>
      <Button type="button" variant="outline" size="sm" className="press" disabled={pending} onClick={() => setOpen(true)} aria-label={`Delete ${name} of ${repo}`}>
        {pending ? <Spinner /> : null}
        Delete
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
            <AlertDialogDescription>Jobs in {repo} that start from now on run without it. Its value is never shown again, so you would need it at hand to save it back.</AlertDialogDescription>
          </AlertDialogHeader>
          <form
            {...form}
            onSubmit={(event) => {
              form.onSubmit(event);
              setOpen(false);
            }}
          >
            <input type="hidden" name="repo" value={repo} />
            <input type="hidden" name="name" value={name} />
            <input type="hidden" name="requestId" value={requestId} />
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="ghost" />}>Keep</AlertDialogClose>
              <Button type="submit" variant="destructive">
                Delete
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogPopup>
      </AlertDialog>
      {state.kind === "error" ? <FormError className="basis-full text-xs">{state.message}</FormError> : null}
    </>
  );
}

/**
 * Whether the recipe's checks, which run the code the agent wrote, get this secret too. Turning it on asks first, since
 * that code can then read the value; turning it off does not. While a change runs the box shows what was asked for.
 */
/** `change` is the server action; a test passes a fake. */
export function SecretChecksToggle({ repo, name, checks, change = setSecretChecks }: { repo: string; name: string; checks: boolean; change?: typeof setSecretChecks }) {
  const id = useId();
  const [confirming, setConfirming] = useState(false);
  const [requested, setRequested] = useState(checks);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const { state, pending, ready, dispatch } = useFormAction<SecretChecksState>(
    async (previous, data) => {
      const result = await change(previous, data);
      setRequestId(crypto.randomUUID());
      return result;
    },
    IDLE,
    kindError,
    { typed: false },
  );
  const send = (on: boolean) => {
    const data = new FormData();
    data.set("repo", repo);
    data.set("name", name);
    data.set("requestId", requestId);
    data.set("checks", String(on));
    setRequested(on);
    startTransition(() => dispatch(data));
  };
  const shown = pending ? requested : checks;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-start gap-2">
        <input
          id={id}
          type="checkbox"
          checked={shown}
          disabled={!ready}
          aria-busy={pending || undefined}
          aria-label={`Also available to recipe checks for ${name} of ${repo}`}
          aria-describedby={`${id}-help`}
          onChange={(event) => {
            if (pending) return;
            if (event.currentTarget.checked) setConfirming(true);
            else send(false);
          }}
          className="mt-0.5 size-4 shrink-0 accent-primary aria-busy:opacity-64"
        />
        <div className="flex flex-col gap-0.5 leading-snug">
          <label htmlFor={id} className="font-medium text-xs">
            Also available to recipe checks
          </label>
          <p id={`${id}-help`} className="text-pretty text-muted-foreground text-xs">
            {shown
              ? "Checks of the agent's commits get it too, so code the agent writes can read it."
              : "Only setup before the agent starts gets it. Checks of the agent's commits run without it."}
          </p>
        </div>
      </div>
      {state.kind === "error" ? <FormError className="text-xs">{state.message}</FormError> : state.kind === "changed" ? <Done>{state.message}</Done> : null}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Let recipe checks read {name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Recipe checks install and run the code the agent wrote, so that code can read {name}&apos;s value and send it anywhere the sandbox reaches, GitHub included. Turn this on only
              for a value you would hand the agent itself, such as a test-only key.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" />}>Keep it from checks</AlertDialogClose>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setConfirming(false);
                send(true);
              }}
            >
              Let checks read it
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
