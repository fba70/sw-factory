"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { FormError } from "@/components/form-error";
import { rowError, SaveRow } from "@/components/setup/save-row";
import { FieldMessage, refusalProps, useFocusRefused } from "@/components/kit/field-refusal";
import { kindError, useFormAction } from "@/components/kit/use-form-action";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { checkLinearAgain, type LinearFormState, saveLinear } from "../../app/(dashboard)/setup/linear/actions";

/** A saved key gets no line here: the page's own status line says the key is being checked, and then what Linear said. */
const STATUS: Partial<Record<LinearFormState["kind"], string>> = { saved: "Saved." };

export function LinearForm({ saved, repos, defaultRepo, oauthClientId }: { saved: boolean; repos: readonly string[]; defaultRepo: string | null; oauthClientId: string | null }) {
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const { state, pending, form } = useFormAction(
    async (previous: LinearFormState, data: FormData) => {
      try {
        return await saveLinear(previous, data);
      } finally {
        setRequestId(crypto.randomUUID());
      }
    },
    { kind: "idle" },
    kindError,
  );
  const formRef = useRef<HTMLFormElement>(null);
  useFocusRefused(formRef, state);
  const invalid = (field: string, help?: string) => refusalProps(state, field, "linear-error", help);
  return (
    <section className="overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs/5">
      <form ref={formRef} {...form} aria-label="Linear connection" className="flex flex-col">
          <input type="hidden" name="requestId" value={requestId} />
          <div className="flex w-full flex-col gap-5 p-4">
            <Field>
              <FieldLabel htmlFor="apiKey">API key</FieldLabel>
              <Input id="apiKey" {...invalid("apiKey")} name="apiKey" type="password" autoComplete="off" required={!saved} placeholder={saved ? "Stored. Paste a new key to replace it." : "lin_api_…"} />
              <FieldDescription>A personal API key from Linear's Settings, Security and access. The factory comments on issues, moves them and makes its webhook with it, so use an admin's key.</FieldDescription>
              <FieldMessage state={state} field="apiKey" messageId="linear-error" />
            </Field>
            <Field>
              <FieldLabel htmlFor="defaultRepo">Default repository</FieldLabel>
              <NativeSelect id="defaultRepo" {...invalid("defaultRepo")} name="defaultRepo" className="w-full" defaultValue={defaultRepo ?? ""}>
                <NativeSelectOption value="">None (refuse unlabeled issues)</NativeSelectOption>
                {repos.map((repo) => (
                  <NativeSelectOption key={repo} value={repo}>
                    {repo}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldDescription>Where an issue runs when it has no label from the Repository group. With None, such an issue is refused.</FieldDescription>
              <FieldMessage state={state} field="defaultRepo" messageId="linear-error" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="oauthClientId">OAuth client ID</FieldLabel>
                <Input id="oauthClientId" {...invalid("oauthClientId")} name="oauthClientId" autoComplete="off" defaultValue={oauthClientId ?? ""} />
              </Field>
              <Field>
                <FieldLabel htmlFor="oauthClientSecret">OAuth client secret</FieldLabel>
                <Input id="oauthClientSecret" {...invalid("oauthClientSecret")} name="oauthClientSecret" type="password" autoComplete="off" placeholder={oauthClientId ? "Stored. Paste a new secret to replace it." : ""} />
              </Field>
            </div>
            <p className="-mt-3 text-muted-foreground text-xs">Optional. A Linear OAuth app lets members link their Linear account on their account page, so their actions show their name.</p>
          </div>
        <SaveRow pending={pending} errorId="linear-error" error={rowError(state)} status={STATUS[state.kind] ?? null} label={saved ? "Save" : "Connect Linear"} />
      </form>
    </section>
  );
}

export function LinearCheckAgain() {
  const { state, pending, form: checkForm } = useFormAction(checkLinearAgain, { kind: "idle" }, kindError);
  return (
    <form {...checkForm} aria-label="Check the Linear connection again" className="flex items-center gap-3">
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        {pending ? <Spinner /> : null}
        Check again
      </Button>
      {state.kind === "error" ? <FormError>{state.message}</FormError> : null}
      {state.kind === "checking" ? (
        <span role="status" className="text-sm text-muted-foreground">
          Checking again.
        </span>
      ) : null}
    </form>
  );
}
