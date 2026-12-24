"use client";

import { jobActions } from "@factory/core";
import { useCallback } from "react";
import { JobControls } from "@/app/(dashboard)/jobs/[id]/controls";
import { JobActivity } from "@/components/activity/job-activity";
import { useMe } from "@/components/me";
import { actsOf, type JobView, type MessageRoute, messageRoute } from "../../live/timeline";
import type { FeedStatus } from "../../live/use-event-source";
import { Attempts } from "./attempts";
import { ChecksPanel } from "./checks";
import { CommandBox } from "./command-box";
import { DetailRow } from "./detail-row";
import { FeedReachProvider } from "./feed-reach";
import type { JobTab } from "./job-tab";
import { controlsApply, focusOf, NextAction } from "./next-action";
import { ReplayHeader, RunReplay } from "./replay/run-replay";
import { JobTabs } from "./tabs";

const MESSAGE_SUMMARY: Record<MessageRoute, string> = { steer: "Steer the running turn", continue: "Start a new turn", send_back: "Send back to Implementing" };

/** Everything below the focus, one hairline row each, closed until opened. */
function Details({ job, view, readAt }: { job: string; view: JobView; readAt: number }) {
  const can = jobActions(actsOf(view), useMe());
  const focus = focusOf(view, can);
  const prompt = view.prompt && view.prompt !== view.title ? view.prompt : null;
  const message = (focus === "merge" || focus === "pr_failed") && controlsApply(view, can);
  if (!prompt && !view.checks && view.earlier.length === 0 && !message) return null;
  const route = messageRoute(view);
  return (
    <div className="flex flex-col divide-y overflow-hidden rounded-lg border">
      {prompt ? (
        <DetailRow label="Prompt" summary={<span className="truncate">{prompt.split("\n", 1)[0]}</span>}>
          <p className="whitespace-pre-wrap break-words text-muted-foreground">{prompt}</p>
        </DetailRow>
      ) : null}
      <ChecksPanel checks={view.checks} />
      <Attempts view={view} readAt={readAt} />
      {message ? (
        <DetailRow label="Message the agent" summary={route ? MESSAGE_SUMMARY[route] : "Interrupt the turn"}>
          <JobControls job={job} view={view} />
        </DetailRow>
      ) : null}
    </div>
  );
}

/** The answer box of the open question on the shown tab, which the Diff tab's review sends a person to. */
export const ANSWER_FIELD = "data-question-answer";

export interface JobDetailProps {
  job: string;
  view: JobView;
  status: FeedStatus;
  lastInitialKey: string | null;
  loadOlder: () => Promise<void>;
  tab: JobTab;
  onTab: (tab: JobTab) => void;
  readAt: number;
  /** False where the host already names the job, as the side panel's heading does. */
  titled?: boolean;
}

/** A job's one header, its tab bar right under it, and the tabs. It sizes to its container, so a page or a side panel can hold it. */
export function JobDetail({ job, view, status, lastInitialKey, loadOlder, tab, onTab, readAt, titled = true }: JobDetailProps) {
  const toQuestion = useCallback(() => {
    onTab("timeline");
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[role="tabpanel"]:not([hidden]) [${ANSWER_FIELD}]`)?.focus());
  }, [onTab]);
  return (
    <FeedReachProvider value={status}>
    <div className="@container flex min-w-0 flex-col">
      <ReplayHeader job={job} view={view} status={status} readAt={readAt} titled={titled} />
      <JobTabs
        job={job}
        view={view}
        tab={tab}
        onTab={onTab}
        onQuestion={toQuestion}
        lead={<NextAction job={job} view={view} />}
        timeline={<RunReplay job={job} view={view} status={status} lastInitialKey={lastInitialKey} loadOlder={loadOlder} onTab={onTab} readAt={readAt} details={<Details job={job} view={view} readAt={readAt} />} />}
        command={<CommandBox job={job} view={view} />}
        activity={<JobActivity activity={view.activity} />}
      />
    </div>
    </FeedReachProvider>
  );
}
