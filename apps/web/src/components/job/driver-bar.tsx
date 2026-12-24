"use client";

import { type ActionState, jobActions, type JobActions, MESSAGE_TEXT_MAX } from "@factory/core";
import { HandIcon, TerminalIcon, UndoDotIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useActorName, Who } from "@/components/activity/actor-names";
import { kindError, useFormAction } from "@/components/kit/use-form-action";
import { LocalTime } from "@/components/local-time";
import { useMe } from "@/components/me";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogPopup,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { type DriverFormState, handBack, takeOver } from "../../jobs/actions";
import { noText } from "../../jobs/refusals";
import { actsOf, type DriverView, driverOfView, type JobView } from "../../live/timeline";
import { useUnreachable } from "./feed-reach";
import { Reason } from "./reason";

const TAKE_OVER_HINT = "Taking over stops the factory from starting turns or merges on its own. Turns already running finish.";

const commands = (n: number) => (n === 1 ? "1 command" : `${n} commands`);

export function commandsNotice(acts: Pick<ActionState, "stage" | "live" | "commandsUnpushed">): string | null {
  const n = acts.commandsUnpushed;
  if (n === 0) return null;
  if (acts.stage === "waiting") return `You ran ${commands(n)}. The answer to the open question starts the turn that pushes your changes.`;
  if (acts.live) return `The changes of ${commands(n)} are not pushed yet. The turn under way pushes them, and the factory merges nothing on its own until it has.`;
  return `You ran ${commands(n)}. Handing back starts a turn that pushes your changes.`;
}

function CommandsNotice({ text }: { text: string }) {
  return (
    <p className="flex gap-2 text-pretty text-muted-foreground">
      <TerminalIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>{text}</span>
    </p>
  );
}

function useDriverForm(action: typeof takeOver, typed: boolean) {
  const [requestId] = useState(() => crypto.randomUUID());
  const { state, pending, form } = useFormAction<DriverFormState>(action, { kind: "idle" }, kindError, { typed });
  return { requestId, state, form, waiting: pending || state.kind === "recorded" };
}

type Hold = "mine" | "other" | "free";
type FocusTarget = "hand_back" | "take_over";

const holdOf = (view: JobView, me: string): Hold => {
  const holder = driverOfView(view);
  return holder === null ? "free" : holder.by === me ? "mine" : "other";
};

/**
 * Taking the job, plainly or by force, and handing it back each swap the pressed button for another, which drops
 * focus to the page. When the hold changes to yours, Hand back takes focus, and when you let it go, Take over does,
 * if focus is lost by then. A page that opens on a hold moves nothing. Call it once per job view, in a component that
 * lives through the swap.
 */
export function useHoldFocus(job: string, view: JobView) {
  const hold = holdOf(view, useMe().actor);
  const previous = useRef<Hold | null>(null);
  useEffect(() => {
    const from = previous.current;
    previous.current = hold;
    if (from === null || from === hold) return;
    const target: FocusTarget | null = hold === "mine" ? "hand_back" : from === "mine" && hold === "free" ? "take_over" : null;
    if (!target) return;
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (lost) document.querySelector<HTMLElement>(`[data-hold-focus="${target}"][data-job="${CSS.escape(job)}"]`)?.focus();
  }, [job, hold]);
}

/** Where a header button reports its failure, so the header shows one error in its own slot instead of under each button. */
export type ReportError = (message: string | null) => void;

function FormError({ state }: { state: DriverFormState }) {
  return state.kind === "error" ? (
    <p className="text-xs text-destructive-foreground" aria-live="polite">
      {state.message}
    </p>
  ) : null;
}

function TakeOverButton({ job, offer, holder, onError }: { job: string; offer: JobActions["takeOver"]; holder: DriverView | null; onError?: ReportError }) {
  const { requestId, state, form, waiting } = useDriverForm(takeOver, false);
  const unreachable = useUnreachable();
  useEffect(() => {
    if (!onError) return;
    onError(state.kind === "error" ? state.message : null);
    return () => onError(null);
  }, [state, onError]);
  const fields = (
    <>
      <input type="hidden" name="job" value={job} />
      <input type="hidden" name="displaces" value={holder?.by ?? ""} />
      <input type="hidden" name="requestId" value={requestId} />
    </>
  );
  const icon = waiting ? <Spinner /> : <HandIcon />;
  if (offer === "force" && holder) {
    return (
      <div className="flex flex-col items-end gap-1">
        <AlertDialog>
          <AlertDialogTrigger render={<Button variant="outline" size="sm" disabled={waiting} className="press" />}>
            {icon}
            Take over
          </AlertDialogTrigger>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Take the job from <Who actor={holder.by} className="" />?
              </AlertDialogTitle>
              <AlertDialogDescription>
                <Who actor={holder.by} className="" /> holds this job. You become its driver, and they can no longer steer it, answer it or merge it.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <form {...form}>
              {fields}
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="outline" />}>Keep their hold</AlertDialogClose>
                <Button type="submit" disabled={waiting || unreachable !== null} className="press">
                  Take over
                </Button>
              </AlertDialogFooter>
              {state.kind === "error" ? (
                <p role="alert" className="px-6 pb-4 text-sm text-destructive-foreground">
                  {state.message}
                </p>
              ) : null}
            </form>
          </AlertDialogPopup>
        </AlertDialog>
      </div>
    );
  }
  return (
    <form {...form} className="flex flex-col items-end gap-1">
      {fields}
      <Button data-hold-focus="take_over" data-job={job} type="submit" variant="outline" size="sm" disabled={offer !== true || waiting || unreachable !== null} title={unreachable ?? undefined} className="press">
        {icon}
        Take over
      </Button>
      {onError ? null : <FormError state={state} />}
    </form>
  );
}

export function HandBackButton({ job, acts, holder, forced, quiet = false }: { job: string; acts: ActionState; holder: string; forced: boolean; quiet?: boolean }) {
  const atQuestion = acts.stage === "waiting";
  const { requestId, state, form, waiting } = useDriverForm(handBack, !atQuestion);
  const notice = commandsNotice(acts);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (state.kind === "error") confirm.current?.focus();
  }, [state]);
  return (
    <div className="flex flex-col items-end gap-1">
      <AlertDialog>
        <AlertDialogTrigger data-hold-focus="hand_back" data-job={job} render={<Button size="sm" variant={quiet ? "outline" : "default"} disabled={waiting} className="press" />}>
          {waiting ? <Spinner /> : <UndoDotIcon />}
          Hand back
        </AlertDialogTrigger>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{forced ? <>Hand back <Who actor={holder} className="" />&rsquo;s hold?</> : "Hand the job back to the factory?"}</AlertDialogTitle>
            <AlertDialogDescription>The factory picks the job up from its current stage. If CI failed, the agent gets a round to fix it, and a merge the repository allows goes ahead.</AlertDialogDescription>
          </AlertDialogHeader>
          <form {...form} className="flex flex-col">
            <input type="hidden" name="job" value={job} />
            <input type="hidden" name="requestId" value={requestId} />
            <div className="flex flex-col gap-4 px-6 pb-6">
              {atQuestion ? (
                <p className="text-sm text-pretty">The open question still needs an answer. Its answer starts the factory&rsquo;s next turn, so a hand back here takes no note.</p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="hand-back-note" className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm font-medium">
                    Note for the agent
                    <span className="text-xs font-normal text-muted-foreground">Optional. A note starts a turn with it.</span>
                  </label>
                  <Textarea id="hand-back-note" name="note" rows={3} maxLength={MESSAGE_TEXT_MAX} placeholder="What should the agent do next?" />
                </div>
              )}
              {notice ? (
                <div className="text-sm">
                  <CommandsNotice text={notice} />
                </div>
              ) : null}
              {state.kind === "error" ? (
                <p role="alert" className="text-sm text-destructive-foreground">
                  {state.message}
                </p>
              ) : null}
            </div>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>Keep driving</AlertDialogClose>
              <Button ref={confirm} type="submit" aria-disabled={waiting} onClick={(e) => waiting && e.preventDefault()} className="press">
                {waiting ? <Spinner /> : null}
                Hand back
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

function FreeDriver({ job, offer, onError }: { job: string; offer: JobActions["takeOver"]; onError?: ReportError }) {
  const refusal = offer === true || offer === "force" ? null : offer;
  const name = useActorName(refusal?.by ?? "");
  const hint = refusal ? noText(refusal, refusal.by ? name : null) : TAKE_OVER_HINT;
  return (
    <section aria-label="Driver" className="flex items-center gap-2" title={hint}>
      {refusal ? <span className="max-w-56 text-pretty text-right text-xs text-muted-foreground">{hint}</span> : <span className="sr-only">{hint}</span>}
      <TakeOverButton job={job} offer={offer} holder={null} onError={onError} />
    </section>
  );
}

/** Nobody holds the job: one Take over button for the header. Held: a slim strip that says who drives and offers Hand back. */
export function DriverBar({ job, view, onError }: { job: string; view: JobView; onError?: ReportError }) {
  const me = useMe();
  const acts = actsOf(view);
  const can = jobActions(acts, me);
  const holder = driverOfView(view);
  const key = holder ? `${holder.by}:${holder.since}` : "free";
  if (!holder) {
    const offer = can.takeOver;
    if (offer !== true && offer !== "force" && offer.no === "terminal") return null;
    return <FreeDriver key={key} job={job} offer={offer} onError={onError} />;
  }
  const mine = holder.by === me.actor;
  const notice = mine ? commandsNotice(acts) : null;
  const handing = can.handBack === true || can.handBack === "force";
  return (
    <section
      key={key}
      aria-label="Driver"
      data-driver={mine ? "me" : "other"}
      className={cn("flex flex-col gap-1.5 rounded-xl border px-3.5 py-2.5 text-[13px]", mine ? "bg-muted/50" : "border-warning/32 bg-warning/6")}
    >
      <div className="flex flex-col gap-2 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <HandIcon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", mine ? "text-foreground" : "text-warning-foreground")} />
          <p className="min-w-0 text-pretty">
            <span className="font-medium">Taken over by {mine ? "you" : <Who actor={holder.by} />}. The factory starts nothing on its own.</span>{" "}
            <span className="text-muted-foreground">
              Since <LocalTime iso={holder.since} className="tabular-nums" />
              {mine ? ". Hand it back when you are done." : ". Only they can steer, answer or merge it."}
            </span>
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-start justify-end gap-2">
          {can.takeOver === "force" ? <TakeOverButton job={job} offer={can.takeOver} holder={holder} /> : null}
          {handing ? <HandBackButton job={job} acts={acts} holder={holder.by} forced={can.handBack === "force"} quiet /> : null}
        </div>
      </div>
      {can.handBack !== true && can.handBack !== "force" && can.handBack.no === "command_open" ? <Reason no={can.handBack} className="sm:text-right" /> : null}
      {notice ? (
        <div className="text-xs">
          <CommandsNotice text={notice} />
        </div>
      ) : null}
    </section>
  );
}
