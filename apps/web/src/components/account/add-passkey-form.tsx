"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/form-error";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { FingerprintIcon, PlusIcon } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { errorCodeOf } from "@/lib/auth-error";

/** Better Auth's own words for the refusals an owner can act on, rewritten to say what to do. */
const PASSKEY_REFUSALS: Partial<Record<string, string>> = {
  // Better Auth adds a passkey only on a session younger than its freshAge.
  SESSION_NOT_FRESH: "Your sign-in is more than a day old. Sign out and sign in again to add a passkey.",
  ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED: "This device already has a passkey for this factory.",
  ERROR_CEREMONY_ABORTED: "The passkey was not added: the prompt was closed or timed out.",
};

export function addPasskeyError(error: { code?: string | undefined; message?: string | undefined }): string {
  const code = errorCodeOf(error);
  return (code && PASSKEY_REFUSALS[code]) ?? error.message ?? "The passkey was not added.";
}

/** A name the owner can tell apart in the list when they typed none: the browser and the system, like "Chrome on macOS". */
export function deviceName(userAgent: string): string {
  const browser = /Edg\//.test(userAgent) ? "Edge" : /Firefox\//.test(userAgent) ? "Firefox" : /Chrome\//.test(userAgent) ? "Chrome" : /Safari\//.test(userAgent) ? "Safari" : "Browser";
  const system = /iPhone|iPad/.test(userAgent) ? "iOS" : /Android/.test(userAgent) ? "Android" : /Mac OS X/.test(userAgent) ? "macOS" : /Windows/.test(userAgent) ? "Windows" : /Linux/.test(userAgent) ? "Linux" : null;
  return system ? `${browser} on ${system}` : browser;
}

/** `first`: no passkey yet, so adding one is the step Setup sent the owner here for, and the button is the primary one, as there. */
export function AddPasskeyForm({ first = false }: { first?: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name") ?? "").trim() || deviceName(navigator.userAgent);
    setPending(true);
    setError(null);
    const result = await authClient.passkey.addPasskey({ name });
    setPending(false);
    if (result?.error) return setError(addPasskeyError(result.error));
    form.reset();
    router.refresh();
  }

  return (
    <form onSubmit={add} className="flex flex-col gap-1.5 border-t p-3">
      <div className="flex flex-col gap-2 sm:flex-row">
        <InputGroup>
          <InputGroupAddon>
            <FingerprintIcon />
          </InputGroupAddon>
          <InputGroupInput aria-label="Passkey name (optional)" aria-describedby="passkey-name-help" name="name" autoComplete="off" placeholder="Name it, like Work laptop" aria-invalid={error ? true : undefined} />
        </InputGroup>
        <Button type="submit" variant={first ? "default" : "outline"} disabled={pending} className="shrink-0 transition-[scale,background-color,box-shadow] duration-150 ease-out active:scale-[0.97]">
          {pending ? <Spinner /> : <PlusIcon />}
          Add passkey
        </Button>
      </div>
      {error ? <FormError className="px-0.5 text-xs">{error}</FormError> : <p id="passkey-name-help" className="px-0.5 text-muted-foreground text-xs">Your browser or password manager stores it. Without a name, it is named after this browser.</p>}
    </form>
  );
}
