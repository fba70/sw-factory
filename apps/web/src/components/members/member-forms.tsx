"use client";

import { CheckIcon, CopyIcon, EllipsisIcon, UserMinusIcon } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useRouter } from "next/navigation";
import { createContext, type ReactNode, use, useEffect, useId, useState } from "react";
import { LocalTime } from "@/components/local-time";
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

type Link = { login: string; path: string; expiresAt: string };

/**
 * The link an invite just made, kept by login, so its panel always shows in that login's row however it was made: from the
 * invite field or from a row's New link. A token is shown only once, so the panel lives only in this page's memory.
 */
const FreshLinks = createContext<{ links: Partial<Record<string, Link>>; show: (link: Link) => void; forget: (login: string) => void }>({
  links: {},
  show: () => {},
  forget: () => {},
});

export function InviteLinks({ children }: { children: ReactNode }) {
  const [links, setLinks] = useState<Partial<Record<string, Link>>>({});
  const show = (link: Link) => setLinks((current) => ({ ...current, [link.login]: link }));
  const forget = (login: string) => setLinks(({ [login]: _gone, ...rest }) => rest);
  return <FreshLinks value={{ links, show, forget }}>{children}</FreshLinks>;
}

/** The result together with what it was sent for, so a refusal can clear once the field or the seat moves on. A failed request knows neither, so `login` is null and its error stays. */
type Sent<S> = { result: S; login: string | null; version: string | null };

/** `typed`: the invite field holds a typed login, which a failure keeps; New link and Invite again hold nothing typed. */
function useInvite({ onInvited, typed }: { onInvited?: () => void; typed: boolean }) {
  const { show } = use(FreshLinks);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const { state, pending, form } = useFormAction(
    async (previous: Sent<InviteState>, data: FormData): Promise<Sent<InviteState>> => {
      const result = await invite(previous.result, data);
      setRequestId(crypto.randomUUID());
      if (result.kind === "invited") {
        show({ login: result.login, path: result.path, expiresAt: result.expiresAt });
        onInvited?.();
      }
      return { result, login: String(data.get("login") ?? ""), version: (data.get("version") as string | null) ?? null };
    },
    { result: { kind: "idle" }, login: "", version: null },
    (message) => ({ result: { kind: "error" as const, message }, login: null, version: null }),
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

function InviteLink({ login, path, expiresAt }: Link) {
  const [copied, setCopied] = useState(false);
  const reduce = useReducedMotion();
  const link = new URL(path, window.location.origin).toString();
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className="flex basis-full flex-col gap-2 rounded-xl border bg-card p-3 text-left"
      data-invite-for={login}
      initial={reduce ? false : { opacity: 0, y: 6 }}
      role="status"
      transition={{ duration: 0.2, ease: easeOut }}
    >
      <span className="font-medium text-sm">Send this link to {login}. It is shown only now.</span>
      <div className="flex gap-2">
        <Input readOnly value={link} aria-label={`Invite link for ${login}`} data-testid="invite-link" className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
        <Button
          type="button"
          variant="outline"
          className={cn(press, "min-w-24 shrink-0")}
          onClick={() => {
            void navigator.clipboard.writeText(link).then(() => setCopied(true));
          }}
        >
          {copied ? <CheckIcon className="text-success-foreground" /> : <CopyIcon />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <span className="text-muted-foreground text-xs tabular-nums">
        It admits the GitHub account {login} once, until <LocalTime iso={new Date(expiresAt).toISOString()} format="date" />.
      </span>
    </motion.div>
  );
}

export function InviteForm() {
  const id = useId();
  const [login, setLogin] = useState("");
  // The link shows in the new invite's row. Clearing the field means a second click cannot re-invite the login and void it.
  const { requestId, sent, form, pending } = useInvite({ onInvited: () => setLogin(""), typed: true });
  // A refusal is about the login that was sent: editing the field clears it.
  const error = sent.result.kind === "error" && (sent.login === null || sent.login === login) ? sent.result.message : null;
  return (
    <form {...form} className="flex flex-col gap-3" aria-label="Invite a member">
      <input type="hidden" name="requestId" value={requestId} />
      <div className="flex flex-col gap-2 rounded-xl border bg-card p-3 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Input
            aria-describedby={error ? `${id}-error` : undefined}
            aria-invalid={error ? true : undefined}
            aria-label="GitHub login"
            autoComplete="off"
            name="login"
            onChange={(event) => setLogin(event.target.value)}
            placeholder="GitHub login, like hubot"
            required
            spellCheck={false}
            value={login}
          />
          {error ? (
            <p className="px-0.5 text-destructive-foreground text-xs" id={`${id}-error`}>
              {error}
            </p>
          ) : null}
        </div>
        <Button className={press} disabled={pending || !login.trim()} type="submit">
          {pending ? <Spinner /> : null}
          Invite
        </Button>
      </div>
    </form>
  );
}

/**
 * A seat's invite controls and their result: New link and Revoke on an open invite, Invite again on a removed seat. The
 * buttons sit in the row's action group, and the link panel takes the row's full width below. Each sends the seat version
 * the row shows, so a tab that missed a change in another tab is refused instead of undoing it. The row has one result
 * slot: the latest action's result replaces the other's.
 */
export function InviteActions({ login, version, removed }: { login: string; version: number; removed: boolean }) {
  const { links } = use(FreshLinks);
  const { requestId, sent, form, pending } = useInvite({ typed: false });
  const [confirming, setConfirming] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [latest, setLatest] = useState<"invite" | "revoke">("invite");
  const link = links[login];
  const result = sent.login === null || sent.version === String(version) ? sent.result : { kind: "idle" as const };
  const verb = removed ? "Invite again" : "New link";
  return (
    <>
      <div className="ms-11 flex flex-wrap items-center gap-1.5 sm:ms-auto">
        <Button type="button" variant="outline" size="sm" className={cn(press, "min-w-[5.5rem]")} disabled={pending} onClick={() => setConfirming(true)}>
          {pending ? <Spinner /> : null}
          {verb}
        </Button>
        {removed ? null : (
          <Button className={press} onClick={() => setRevoking(true)} size="sm" variant="outline">
            Revoke
          </Button>
        )}
      </div>
      {/* Outside the button group, so its result takes the row's full width below and the buttons keep their place. */}
      {removed ? null : <RemoveDialog login={login} version={version} state="invited" open={revoking} onOpenChange={setRevoking} showsResult={latest === "revoke"} onSend={() => setLatest("revoke")} />}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{removed ? `Invite ${login} again?` : `Make a new link for ${login}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {removed ? `${login} gets a new link that admits them once. It is shown only once.` : `The link you sent ${login} stops working at once. The new one is shown only once.`}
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
            <input type="hidden" name="login" value={login} />
            <input type="hidden" name="requestId" value={requestId} />
            <input type="hidden" name="version" value={version} />
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="ghost" />}>{removed ? "Cancel" : "Keep the old link"}</AlertDialogClose>
              <Button type="submit">{verb}</Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogPopup>
      </AlertDialog>
      {link && !removed ? <InviteLink {...link} /> : null}
      {latest === "invite" && result.kind === "stale" ? <StaleNotice message={result.message} /> : null}
      {latest === "invite" && result.kind === "error" ? <RowError message={result.message} /> : null}
    </>
  );
}

const REMOVE_COPY = {
  invited: { button: "Revoke", title: "Revoke the invite", body: "The link stops working. You can invite this login again later." },
  active: { button: "Remove", title: "Remove the member", body: "They are signed out now and cannot sign in again. Every job they drive is handed back to the agent." },
} as const;

/** `showsResult` is false once another action in the same row ran later, so the row shows only the latest result. */
function RemoveDialog({
  login,
  version,
  state,
  open,
  onOpenChange,
  showsResult = true,
  onSend,
}: {
  login: string;
  version: number;
  state: keyof typeof REMOVE_COPY;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  showsResult?: boolean;
  onSend?: () => void;
}) {
  const { forget } = use(FreshLinks);
  const [requestId] = useState(() => crypto.randomUUID());
  const { state: sent, form: removeForm } = useFormAction(
    async (previous: Sent<RemoveState>, data: FormData): Promise<Sent<RemoveState>> => {
      const result = await remove(previous.result, data);
      if (result.kind === "removed") forget(login);
      return { result, login, version: (data.get("version") as string | null) ?? null };
    },
    { result: { kind: "idle" }, login, version: null },
    (message) => ({ result: { kind: "error" as const, message }, login: null, version: null }),
    { typed: false },
  );
  const result = sent.login === null || sent.version === String(version) ? sent.result : { kind: "idle" as const };
  const copy = REMOVE_COPY[state];
  return (
    <>
      <AlertDialog onOpenChange={onOpenChange} open={open}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {copy.title} for {login}?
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
            <input type="hidden" name="login" value={login} />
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
export function MemberMenu({ login, version }: { login: string; version: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Menu>
        <MenuTrigger render={<Button aria-label={`Actions for ${login}`} className={cn("col-start-2 row-start-1 justify-self-end sm:col-start-auto sm:row-start-auto", press)} size="icon-sm" variant="ghost" />}>
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end" className="w-52">
          <MenuItem onClick={() => setOpen(true)} variant="destructive">
            <UserMinusIcon />
            Remove
          </MenuItem>
        </MenuPopup>
      </Menu>
      <RemoveDialog login={login} version={version} state="active" open={open} onOpenChange={setOpen} />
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

export function SeatRow({ login, state, children }: { login: string; state: string; children: React.ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <motion.li
      animate={{ opacity: 1, height: "auto" }}
      className="overflow-hidden border-b last:border-b-0"
      data-login={login}
      data-state={state}
      exit={{ opacity: 0, height: 0 }}
      initial={reduce ? false : { opacity: 0, height: 0 }}
      transition={reduce ? { duration: 0 } : { duration: 0.22, ease: easeOut }}
    >
      {children}
    </motion.li>
  );
}
