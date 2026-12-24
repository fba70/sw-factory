"use client";

import type { ProviderId } from "@factory/core";
import { KeyRoundIcon, TicketIcon } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { FormError } from "@/components/form-error";
import { fieldError, useFormAction } from "@/components/kit/use-form-action";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { saveApiKey, saveSetupToken } from "../../app/(dashboard)/settings/harnesses/actions";

const press = "transition-[scale,box-shadow,background-color] duration-150 ease-out active:scale-[0.97]";

const FORMS = {
  api_key: { action: saveApiKey, field: "apiKey", slug: "api-key", icon: KeyRoundIcon, label: "API key", replacing: "Replace with an API key", placeholder: (label: string) => `${label} API key`, note: "Sealed, never shown again", help: null },
  setup_token: {
    action: saveSetupToken,
    field: "token",
    slug: "setup-token",
    icon: TicketIcon,
    label: "Subscription token",
    replacing: "Replace with a subscription token",
    placeholder: () => "sk-ant-oat01-…",
    note: "Sealed, never shown again",
    help: (
      <>
        Run <span className="font-mono">claude setup-token</span> on your own machine and paste the token it prints.
      </>
    ),
  },
} as const;

/** One credential field in a connection card: label and a quiet note above, the sealed input and Save below. */
export function CredentialForm({ kind, provider, label, replacing }: { kind: keyof typeof FORMS; provider: ProviderId; label: string; replacing: boolean }) {
  const form = FORMS[kind];
  const { state, pending, form: credentialForm } = useFormAction(form.action, { error: null }, fieldError);
  const id = `${provider}-${form.slug}`;
  const helpId = useId();
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const Icon = form.icon;
  useEffect(() => {
    if (state.error) input.current?.focus();
  }, [state]);
  return (
    <form {...credentialForm} data-credential-form={kind} className="flex flex-col gap-2">
      <input type="hidden" name="provider" value={provider} />
      <div className="flex items-baseline justify-between gap-2">
        <label className="font-medium text-sm" htmlFor={id}>
          {replacing ? form.replacing : form.label}
        </label>
        <span className="text-muted-foreground text-xs">{form.note}</span>
      </div>
      <div className="flex gap-2">
        <InputGroup>
          <InputGroupAddon>
            <Icon />
          </InputGroupAddon>
          <InputGroupInput
            id={id}
            ref={input}
            aria-describedby={state.error ? errorId : form.help ? helpId : undefined}
            name={form.field}
            type="password"
            required
            autoComplete="off"
            spellCheck={false}
            aria-invalid={state.error ? true : undefined}
            placeholder={form.placeholder(label)}
            className="font-mono text-[13px] placeholder:font-sans"
          />
        </InputGroup>
        <Button type="submit" variant="outline" disabled={pending} className={`${press} shrink-0`}>
          {pending ? <Spinner /> : null}
          Save
        </Button>
      </div>
      {state.error ? (
        <FormError id={errorId} className="text-xs">
          {state.error}
        </FormError>
      ) : form.help ? <p id={helpId} className="text-muted-foreground text-xs">{form.help}</p> : null}
    </form>
  );
}
