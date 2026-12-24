import type { JobActions, No } from "@factory/core";
import { isStopping, type JobView, type MessageRoute, messageRoute } from "../../../live/timeline";

/** What Request changes can do now: send through the message route, show why someone else's hold blocks it, or say why the job takes no message. */
export type ChangesOffer = { kind: "open"; route: MessageRoute } | { kind: "blocked"; no: No } | { kind: "closed"; reason: string } | { kind: "question" };

export const QUESTION_FIRST = "The job is waiting on its question. Answer it first.";

export interface ReviewOffer {
  changes: ChangesOffer;
  /** The PR head the owner's Merge approves, when the merge is offered. */
  merge: { headSha: string } | null;
}

const CLOSED: Partial<Record<JobView["stage"], string>> = {
  merged: "The job is merged.",
  failed: "The job has failed.",
};

/** Request changes is the message box's steer, and Merge its Merge button, offered on the same facts. */
export function reviewOfferOf(view: JobView, can: JobActions): ReviewOffer {
  const merge = "headSha" in can.merge ? { headSha: can.merge.headSha } : null;
  if (isStopping(view)) return { changes: { kind: "closed", reason: "The job is being stopped." }, merge };
  const route = messageRoute(view);
  if (route === null && view.stage === "waiting") return { changes: { kind: "question" }, merge };
  if (route === null) return { changes: { kind: "closed", reason: CLOSED[view.stage] ?? "The job takes no message now." }, merge };
  return { changes: can.steer === true ? { kind: "open", route } : { kind: "blocked", no: can.steer }, merge };
}
