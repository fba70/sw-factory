"use client";

import { MailIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { fieldError, useFormAction } from "@/components/kit/use-form-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { askForCode, enterCode, type SignInState } from "./actions";

const START: SignInState = { step: "email", email: "", error: null };

const quiet = "underline underline-offset-4 hover:text-foreground";

function Problem({ id, text }: { id: string; text: string | null }) {
  return text ? (
    <p id={id} role="alert" className="text-pretty text-destructive-foreground text-xs">
      {text}
    </p>
  ) : null;
}

/** Two steps on one page. The code step never says whether the address has access, because anyone can type any address here. */
export function SignInForm({ next }: { next: string | null }) {
  const [email, setEmail] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [round, setRound] = useState(0);
  return step === "email" ? (
    <EmailStep email={email} onEmail={setEmail} onSent={() => setStep("code")} />
  ) : (
    <CodeStep
      key={round}
      email={email}
      next={next}
      onBack={() => {
        setRound((n) => n + 1);
        setStep("email");
      }}
    />
  );
}

function EmailStep({ email, onEmail, onSent }: { email: string; onEmail: (email: string) => void; onSent: () => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const { state, pending, ready, form } = useFormAction<SignInState>(
    async (previous, data) => {
      const result = await askForCode(previous, data);
      if (result.step === "code") onSent();
      return result;
    },
    START,
    (message) => ({ ...START, ...fieldError<SignInState>(message) }),
  );
  // The browser skips autofocus in the server render, where the form is still inert.
  useEffect(() => {
    if (ready) input.current?.focus();
  }, [ready]);
  return (
    <form {...form} aria-label="Sign in" className="flex flex-col gap-3">
      <Label htmlFor={`${id}-email`}>Email</Label>
      <Input
        aria-describedby={state.error ? `${id}-error` : undefined}
        aria-invalid={state.error ? true : undefined}
        autoComplete="email"
        id={`${id}-email`}
        ref={input}
        inputMode="email"
        name="email"
        onChange={(event) => onEmail(event.target.value)}
        placeholder="you@example.com"
        required
        size="lg"
        type="email"
        value={email}
      />
      <Problem id={`${id}-error`} text={state.error} />
      <Button type="submit" size="lg" className="press w-full" loading={pending}>
        <MailIcon aria-hidden />
        Email me a code
      </Button>
      <button type="button" className={`self-start text-muted-foreground text-xs ${quiet}`} disabled={!email.trim()} onClick={onSent}>
        I have a code
      </button>
    </form>
  );
}

function CodeStep({ email, next, onBack }: { email: string; next: string | null; onBack: () => void }) {
  const id = useId();
  const [code, setCode] = useState("");
  const { state, pending, form } = useFormAction<SignInState>(
    async (previous, data) => {
      const result = await enterCode(previous, data);
      setCode("");
      return result;
    },
    { step: "code", email, error: null },
    (message) => ({ step: "code", email, error: message }),
  );
  return (
    <form {...form} aria-label="Enter your code" className="flex flex-col gap-3">
      <input type="hidden" name="email" value={email} />
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <p role="status" className="text-pretty text-muted-foreground text-sm">
        If <strong className="break-all font-medium text-foreground">{email}</strong> has access, a code is on its way. It works for five minutes.
      </p>
      <Label htmlFor={`${id}-code`}>Code</Label>
      <Input
        aria-describedby={state.error ? `${id}-error` : undefined}
        aria-invalid={state.error ? true : undefined}
        autoComplete="one-time-code"
        autoFocus
        className="font-mono"
        id={`${id}-code`}
        inputMode="numeric"
        maxLength={7}
        name="code"
        onChange={(event) => setCode(event.target.value)}
        pattern="[0-9 ]*"
        placeholder="123456"
        required
        size="lg"
        value={code}
      />
      <Problem id={`${id}-error`} text={state.error} />
      <Button type="submit" size="lg" className="press w-full" loading={pending}>
        Sign in
      </Button>
      <button type="button" className={`self-start text-muted-foreground text-xs ${quiet}`} onClick={onBack}>
        Use another email or ask for a new code
      </button>
    </form>
  );
}
