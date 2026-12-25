"use client";

import { EllipsisIcon, UserMinusIcon } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useRouter } from "next/navigation";
import { createContext, type ReactNode, use, useId, useState } from "react";
import { CopyButton } from "@/components/kit/copy-button";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogPopup,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useFormAction } from "@/components/kit/use-form-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { invite, type InviteState, remove, type RemoveState } from "../../app/(dashboard)/settings/members/actions";

const easeOut = [0.23, 1, 0.32, 1] as const;
const press = "transition-[color,background-color,box-shadow,scale] duration-150 ease-out active:scale-[0.97]";

type Made = Pick<Extract<InviteState, { kind: "invited" }>, "email" | "mailed" | "signInUrl">;

/**
 * The invites this page just made, kept by address, so what happened to the mail shows in that address's row however it was
 * made: from the invite field or from a row's button.
 */
const FreshInvites = createContext<{ made: Partial<Record<string, Made>>; show: (invite: Made) => void; forget: (email: string) => void }>({
  made: {},
  show: () => {},
  forget: () => {},
});

export function FreshInvitesProvider({ children }: { children: ReactNode }) {
  const [made, setMade] = useState<Partial<Record<string, Made>>>({});
  const show = (invite: Made) => setMade((current) => ({ ...current, [invite.email]: invite }));
  const forget = (email: string) => setMade(({ [email]: _gone, ...rest }) => rest);
  return <FreshInvites value={{ made, show, forget }}>{children}</FreshInvites>;
}

/** The result together with what it was sent for, so a refusal can clear once the field or the seat moves on. A failed request knows neither, so `email` is null and its error stays. */
type Sent<S> = { result: S; email: string | null; version: string | null };

/** `typed`: the invite field holds a typed email, which a failure keeps; a row's button holds nothing typed. */
function useInvite({ onInvited, typed }: { onInvited?: () => void; typed: boolean }) {
  const { show } = use(FreshInvites);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const { state, pending, form } = useFormAction(
    async (previous: Sent<InviteState>, data: FormData): Promise<Sent<InviteState>> => {
      const result = await invite(previous.result, data);
      setRequestId(crypto.randomUUID());
      if (result.kind === "invited") {
        show(result);
        onInvited?.();
      }
      return { result, email: String(data.get("email") ?? ""), version: (data.get("version") as string | null) ?? null };
    },
    { result: { kind: "idle" }, email: "", version: null },
    (message) => ({ result: { kind: "error" as const, message }, email: null, version: null }),
    { typed },
  );
  return { requestId, sent: state, form, pending };
}

/** A refusal because another tab changed the seat, with the reload that shows what changed. */
function StaleNotice({ message }: { message: string }) {
  const router = useRouter();
  return (
    <div role="alert" className="col-span-full flex basis-full items-center gap-3 rounded-lg bg-destructive/8 py-1.5 ps-3 pe-1.5 text-destructive-foreground text-xs">
      <span className="min-w-0 flex-1 text-pretty">{message}</span>
      <Button type="button" size="xs" variant="outline" className={press} onClick={() => router.refresh()}>
        Reload
      </Button>
    </div>
  );
}

/** A failed row action, tinted like the stale notice, across the row's full width under its buttons. */
function RowError({ message }: { message: string }) {
  return (
    <p role="alert" className="col-span-full basis-full text-pretty rounded-lg bg-destructive/8 px-3 py-1.5 text-destructive-foreground text-xs">
      {message}
    </p>
  );
}

/** Says whether the mail went out. When it did not, the owner can send the address themselves: the link holds no secret. */
function InviteOutcome({ email, mailed, signInUrl }: Made) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className="flex basis-full flex-col gap-2 rounded-xl border bg-card p-3 text-left"
      data-invite-for={email}
      data-mailed={mailed}
      initial={reduce ? false : { opacity: 0, y: 6 }}
      role="status"
      transition={{ duration: 0.2, ease: easeOut }}
    >
      <span className="text-pretty font-medium text-sm">{mailed ? `Invite sent to ${email}.` : `The mail to ${email} could not be sent. Send them this link yourself.`}</span>
      {mailed ? null : (
        <div className="flex min-w-0 items-center gap-2">
          <code className="min-w-0 flex-1 break-all rounded-md border bg-muted/40 px-2.5 py-1.5 font-mono text-xs">{signInUrl}</code>
          <CopyButton text={signInUrl} label="Copy the sign-in link" className="shrink-0" />
        </div>
      )}
      <span className="text-muted-foreground text-xs">They sign in with a code sent to that address.</span>
    </motion.div>
  );
}

export function InviteForm() {
  const id = useId();
  const [email, setEmail] = useState("");
  // The outcome shows in the new invite's row. Clearing the field means a second click cannot invite the address twice.
  const { requestId, sent, form, pending } = useInvite({ onInvited: () => setEmail(""), typed: true });
  // A refusal is about the email that was sent: editing the field clears it.
  const error = sent.result.kind === "error" && (sent.email === null || sent.email === email) ? sent.result.message : null;
  return (
    <form {...form} className="flex flex-col gap-3" aria-label="Invite a member">
      <input type="hidden" name="requestId" value={requestId} />
      <div className="flex flex-col gap-2 rounded-xl border bg-card p-3 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Input
            aria-describedby={error ? `${id}-error` : undefined}
            aria-invalid={error ? true : undefined}
            aria-label="Email"
            autoComplete="off"
            inputMode="email"
            name="email"
            onChange={(event) => setEmail(event.target.value)}
            placeholder="Email, like mona@example.com"
            required
            spellCheck={false}
            value={email}
          />
          {error ? (
            <p className="px-0.5 text-destructive-foreground text-xs" id={`${id}-error`}>
              {error}
            </p>
          ) : null}
        </div>
        <Button className={press} disabled={pending || !email.trim()} type="submit">
          {pending ? <Spinner /> : null}
          Invite
        </Button>
      </div>
    </form>
  );
}

/**
 * A seat's invite controls and their result: Invite again and Revoke on an open invite, Invite again on a removed seat. The
 * buttons sit in the row's action group, and the outcome takes the row's full width below. Each sends the seat version
 * the row shows, so a tab that missed a change in another tab is refused instead of undoing it. The row has one result
 * slot: the latest action's result replaces the other's.
 */
export function InviteActions({ email, version, removed }: { email: string; version: number; removed: boolean }) {
  const { made } = use(FreshInvites);
  const { requestId, sent, form, pending } = useInvite({ typed: false });
  const [confirming, setConfirming] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [latest, setLatest] = useState<"invite" | "revoke">("invite");
  const fresh = made[email];
  const result = sent.email === null || sent.version === String(version) ? sent.result : { kind: "idle" as const };
  return (
    <>
      <div className="ms-11 flex flex-wrap items-center gap-1.5 sm:ms-auto">
        <Button type="button" variant="outline" size="sm" className={cn(press, "min-w-[5.5rem]")} disabled={pending} onClick={() => setConfirming(true)}>
          {pending ? <Spinner /> : null}
          Invite again
        </Button>
        {removed ? null : (
          <Button className={press} onClick={() => setRevoking(true)} size="sm" variant="outline">
            Revoke
          </Button>
        )}
      </div>
      {/* Outside the button group, so its result takes the row's full width below and the buttons keep their place. */}
      {removed ? null : <RemoveDialog email={email} version={version} state="invited" open={revoking} onOpenChange={setRevoking} showsResult={latest === "revoke"} onSend={() => setLatest("revoke")} />}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Invite {email} again?</AlertDialogTitle>
            <AlertDialogDescription>
              They get another mail, and seven new days to sign in.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form
            {...form}
            onSubmit={(event) => {
              setLatest("invite");
              form.onSubmit(event);
              setConfirming(false);
            }}
          >
            <input type="hidden" name="email" value={email} />
            <input type="hidden" name="requestId" value={requestId} />
            <input type="hidden" name="version" value={version} />
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="ghost" />}>Cancel</AlertDialogClose>
              <Button type="submit">Invite again</Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogPopup>
      </AlertDialog>
      {fresh && !removed ? <InviteOutcome {...fresh} /> : null}
      {latest === "invite" && result.kind === "stale" ? <StaleNotice message={result.message} /> : null}
      {latest === "invite" && result.kind === "error" ? <RowError message={result.message} /> : null}
    </>
  );
}

const REMOVE_COPY = {
  invited: { button: "Revoke", title: "Revoke the invite", body: "They can no longer sign in with this invite. You can invite this address again later." },
  active: { button: "Remove", title: "Remove the member", body: "They are signed out now and cannot sign in again. Every job they drive is handed back to the agent." },
} as const;

/** `showsResult` is false once another action in the same row ran later, so the row shows only the latest result. */
function RemoveDialog({
  email,
  version,
  state,
  open,
  onOpenChange,
  showsResult = true,
  onSend,
}: {
  email: string;
  version: number;
  state: keyof typeof REMOVE_COPY;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  showsResult?: boolean;
  onSend?: () => void;
}) {
  const { forget } = use(FreshInvites);
  const [requestId] = useState(() => crypto.randomUUID());
  const { state: sent, form: removeForm } = useFormAction(
    async (previous: Sent<RemoveState>, data: FormData): Promise<Sent<RemoveState>> => {
      const result = await remove(previous.result, data);
      if (result.kind === "removed") forget(email);
      return { result, email, version: (data.get("version") as string | null) ?? null };
    },
    { result: { kind: "idle" }, email, version: null },
    (message) => ({ result: { kind: "error" as const, message }, email: null, version: null }),
    { typed: false },
  );
  const result = sent.email === null || sent.version === String(version) ? sent.result : { kind: "idle" as const };
  const copy = REMOVE_COPY[state];
  return (
    <>
      <AlertDialog onOpenChange={onOpenChange} open={open}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {copy.title} for {email}?
            </AlertDialogTitle>
            <AlertDialogDescription>{copy.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <form
            {...removeForm}
            onSubmit={(event) => {
              onSend?.();
              onOpenChange(false);
              removeForm.onSubmit(event);
            }}
          >
            <input type="hidden" name="email" value={email} />
            <input type="hidden" name="requestId" value={requestId} />
            <input type="hidden" name="version" value={version} />
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="ghost" />}>Keep</AlertDialogClose>
              <Button type="submit" variant="destructive">
                {copy.button}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogPopup>
      </AlertDialog>
      {showsResult && result.kind === "stale" ? <StaleNotice message={result.message} /> : null}
      {showsResult && result.kind === "error" ? <RowError message={result.message} /> : null}
    </>
  );
}

/** The ellipsis menu on a member's row. Its one item asks before it removes. */
export function MemberMenu({ email, version }: { email: string; version: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Menu>
        <MenuTrigger render={<Button aria-label={`Actions for ${email}`} className={cn("col-start-2 row-start-1 justify-self-end sm:col-start-auto sm:row-start-auto", press)} size="icon-sm" variant="ghost" />}>
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end" className="w-52">
          <MenuItem onClick={() => setOpen(true)} variant="destructive">
            <UserMinusIcon />
            Remove
          </MenuItem>
        </MenuPopup>
      </Menu>
      <RemoveDialog email={email} version={version} state="active" open={open} onOpenChange={setOpen} />
    </>
  );
}

/** Fades rows in and out as seats move between lists after a server action. */
export function SeatList({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <ul aria-label={label}>
      <AnimatePresence initial={false}>{children}</AnimatePresence>
    </ul>
  );
}

export function SeatRow({ email, state, children }: { email: string; state: string; children: React.ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <motion.li
      animate={{ opacity: 1, height: "auto" }}
      className="overflow-hidden border-b last:border-b-0"
      data-email={email}
      data-state={state}
      exit={{ opacity: 0, height: 0 }}
      initial={reduce ? false : { opacity: 0, height: 0 }}
      transition={reduce ? { duration: 0 } : { duration: 0.22, ease: easeOut }}
    >
      {children}
    </motion.li>
  );
}
