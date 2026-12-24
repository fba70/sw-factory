"use client";

import { MESSAGE_TEXT_MAX } from "@factory/core";
import { ChevronDownIcon, SendIcon, XIcon } from "lucide-react";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { z } from "zod";
import { MergeButton } from "@/app/(dashboard)/jobs/[id]/controls";
import { kindError, useFormAction } from "@/components/kit/use-form-action";
import { Button } from "@/components/ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { type ControlFormState, controlJob } from "../../../jobs/actions";
import type { MessageRoute } from "../../../live/timeline";
import { Reason } from "../reason";
import { anchorLabel, composeReview, type Draft, type SentDraft } from "./message";
import { QUESTION_FIRST, type ReviewOffer } from "./offer";

/** The drafts a submitted form carries, one JSON `SentDraft` per field. The wrapper strips them before the form reaches the action. */
const SENT_FIELD = "sentDraft";

const SentDraftField = z.object({ id: z.string(), body: z.string() });

const sentDraftsOf = (form: FormData): SentDraft[] => form.getAll(SENT_FIELD).map((value) => SentDraftField.parse(JSON.parse(String(value))));

const ROUTE_HINT: Record<MessageRoute, string> = {
  steer: "The agent gets this in its current turn.",
  continue: "Starts a new turn with this message.",
  send_back: "Moves the job back to Implementing with this message.",
};

interface ReviewFormProps {
  job: string;
  drafts: Draft[];
  /** Drafts whose line is no longer in the diff: listed, flagged and left out of the message. */
  gone: ReadonlySet<string>;
  offer: ReviewOffer;
  /** Moves to the open question, which Request changes waits on. */
  onQuestion?: () => void;
  onJump: (draft: Draft) => void;
  onDelete: (id: string) => void;
  /** Called with the drafts the message carried, as it carried them, so drafts added or edited while it was sending stay. */
  onSent: (sent: SentDraft[]) => void;
  close?: ReactNode;
  /** The summary box, which the popover focuses when it opens. */
  summaryRef?: RefObject<HTMLTextAreaElement | null>;
  /** Go to the question, which the popover focuses instead while the question blocks Request changes. */
  questionRef?: RefObject<HTMLButtonElement | null>;
}

/** The summary, the drafts and the two verdicts this job offers: Request changes, sent as one steer, and Merge. */
export function ReviewForm({ job, drafts, gone, offer, onQuestion, onJump, onDelete, onSent, close, summaryRef, questionRef }: ReviewFormProps) {
  const [summary, setSummary] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const composed = composeReview(summary, drafts.filter((d) => !gone.has(d.id)));
  const { state, pending, form: reviewForm } = useFormAction(
    async (previous: ControlFormState, form: FormData) => {
      const sent = sentDraftsOf(form);
      form.delete(SENT_FIELD);
      const next = await controlJob(previous, form);
      if (next.kind === "recorded") {
        setSummary("");
        setRequestId(crypto.randomUUID());
        onSent(sent);
      }
      return next;
    },
    { kind: "idle" },
    kindError,
  );
  const changes = offer.changes;
  const canSend = changes.kind === "open" && composed.text !== "" && !pending;
  return (
    <div className="flex flex-col gap-3">
      <form {...reviewForm} className="flex flex-col gap-3" aria-label="Finish your review">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium">Finish your review</h2>
          {close}
        </div>
        {changes.kind === "question" ? (
          <div className="flex flex-col items-start gap-2 rounded-lg border border-primary/24 bg-primary/5 px-3 py-2.5 text-xs text-pretty">
            <p>{QUESTION_FIRST}</p>
            {onQuestion ? (
              <Button ref={questionRef} type="button" size="xs" variant="outline" className="press bg-background" onClick={onQuestion}>
                Go to the question
              </Button>
            ) : null}
          </div>
        ) : null}
        <input type="hidden" name="job" value={job} />
        <input type="hidden" name="action" value="message" />
        <input type="hidden" name="requestId" value={requestId} />
        <input type="hidden" name="text" value={composed.text} />
        {composed.sent.map((draft) => (
          <input key={draft.id} type="hidden" name={SENT_FIELD} value={JSON.stringify(draft)} />
        ))}
        <Textarea
          ref={summaryRef}
          aria-label="Review summary"
          rows={3}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSend) e.currentTarget.form?.requestSubmit();
          }}
          placeholder="What should the agent change overall? (optional)"
        />
        {drafts.length > 0 ? (
          <ul aria-label="Comments" className="flex max-h-48 flex-col divide-y overflow-y-auto rounded-lg border text-xs">
            {drafts.map((draft) => (
              <li key={draft.id} className="flex items-start gap-2 px-2.5 py-1.5">
                <button type="button" className="min-w-0 flex-1 cursor-pointer text-left outline-none focus-visible:underline" onClick={() => onJump(draft)}>
                  <span className="block truncate font-mono text-muted-foreground">{anchorLabel(draft.anchor)}</span>
                  {gone.has(draft.id) ? <span className="block text-warning-foreground">Line no longer in the diff, so it is not sent</span> : null}
                  <span className="line-clamp-2 break-words">{draft.body}</span>
                </button>
                <Button type="button" size="icon-xs" variant="ghost" aria-label={`Delete comment on ${anchorLabel(draft.anchor)}`} onClick={() => onDelete(draft.id)}>
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">Click a line number, or focus one and press C, to comment on a line.</p>
        )}
        <div className="flex flex-col gap-1 text-xs">
          <span className={cn("text-muted-foreground tabular-nums", composed.text.length > MESSAGE_TEXT_MAX * 0.9 && "text-warning-foreground")}>
            {composed.text.length.toLocaleString("en-US")} / {MESSAGE_TEXT_MAX.toLocaleString("en-US")} characters
          </span>
          {composed.left > 0 || composed.summaryCut ? (
            <p className="text-warning-foreground" role="status">
              {composed.summaryCut ? "The summary is cut to fit. " : ""}
              {composed.left > 0 ? `${composed.left} ${composed.left === 1 ? "comment does" : "comments do"} not fit and ${composed.left === 1 ? "is" : "are"} left out. The message says so.` : ""}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <div className="min-w-0 flex-1">
            {changes.kind === "open" ? (
              state.kind === "error" ? (
                <p className="text-xs text-destructive-foreground" aria-live="polite">
                  {state.message}
                </p>
              ) : (
                <p className="text-xs text-pretty text-muted-foreground">{ROUTE_HINT[changes.route]}</p>
              )
            ) : changes.kind === "blocked" ? (
              <Reason no={changes.no} />
            ) : changes.kind === "question" ? null : (
              <p className="text-xs text-pretty text-muted-foreground">{changes.reason}</p>
            )}
          </div>
          <Button type="submit" size="sm" variant="outline" disabled={!canSend} className="press">
            {pending ? <Spinner /> : <SendIcon />}
            Request changes
          </Button>
        </div>
      </form>
      {offer.merge ? (
        <div className="flex items-center justify-between gap-2 border-t pt-3">
          <p className="text-xs text-muted-foreground">
            Approve and merge the PR at <span className="font-mono">{offer.merge.headSha.slice(0, 7)}</span>.
          </p>
          <MergeButton key={offer.merge.headSha} job={job} headSha={offer.merge.headSha} />
        </div>
      ) : null}
    </div>
  );
}

/** The Review button and its popover. The form stays mounted while the popover is closed, so a half-written summary survives. */
export function ReviewPanel({ open, onOpen, ...form }: Omit<ReviewFormProps, "close" | "summaryRef" | "questionRef"> & { open: boolean; onOpen: (open: boolean) => void }) {
  const summary = useRef<HTMLTextAreaElement>(null);
  const question = useRef<HTMLButtonElement>(null);
  const blocked = form.offer.changes.kind === "question" && form.onQuestion !== undefined;
  return (
    <Popover open={open} onOpenChange={onOpen}>
      <PopoverTrigger render={<Button type="button" size="sm" className="press" />}>
        Review
        {form.drafts.length > 0 ? (
          <span className="rounded-full bg-primary-foreground/20 px-1.5 text-[11px] leading-4 tabular-nums">{form.drafts.length}</span>
        ) : null}
        <ChevronDownIcon className={cn("transition-transform duration-200", open && "rotate-180")} />
      </PopoverTrigger>
      <PopoverPopup align="end" initialFocus={blocked ? question : summary} portalProps={{ keepMounted: true }} className="w-[min(24rem,calc(100vw-2rem))] rounded-2xl">
        <ReviewForm
          {...form}
          summaryRef={summary}
          questionRef={question}
          close={
            <PopoverClose render={<Button type="button" size="icon-xs" variant="ghost" aria-label="Close" />}>
              <XIcon />
            </PopoverClose>
          }
        />
      </PopoverPopup>
    </Popover>
  );
}
