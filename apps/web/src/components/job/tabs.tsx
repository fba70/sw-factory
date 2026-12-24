"use client";

import { FileDiffIcon, FolderTreeIcon, HistoryIcon, ListIcon, type LucideIcon, TerminalIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Tabs, TabsPanel, TabsList, TabsTab } from "@/components/ui/tabs";
import { DiffTab } from "./diff";
import { FilesTab } from "./files";
import { JOB_TABS, type JobTab, jobTabOf } from "./job-tab";
import type { JobView } from "../../live/timeline";

const TAB: Record<JobTab, { label: string; icon: LucideIcon }> = {
  timeline: { label: "Timeline", icon: ListIcon },
  diff: { label: "Diff", icon: FileDiffIcon },
  files: { label: "Files", icon: FolderTreeIcon },
  command: { label: "Command", icon: TerminalIcon },
  activity: { label: "History", icon: HistoryIcon },
};

interface JobTabsProps {
  job: string;
  view: JobView;
  tab: JobTab;
  onTab: (tab: JobTab) => void;
  timeline: ReactNode;
  command: ReactNode;
  activity: ReactNode;
  /** What leads the Files, Command and History tabs, and the Diff tab while it has no diff: the job's next action. Timeline places its own. */
  lead?: ReactNode;
  /** Moves to the open question from the Diff tab's review. */
  onQuestion?: () => void;
}

/** A tool tab's body: the next action first, then the tab's own content, in a reading column. */
function Column({ lead, children }: { lead: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6">
      {lead}
      {children}
    </div>
  );
}

/** The tab bar sits right under the job's header on every tab, so it never moves when a tab changes. */
export function JobTabs({ job, view, tab, onTab, timeline, command, activity, lead = null, onQuestion }: JobTabsProps) {
  return (
    <Tabs value={tab} onValueChange={(value) => onTab(jobTabOf(value))} className="gap-0">
      <div className="overflow-x-auto border-b px-2 [scrollbar-width:none] @3xl:px-3">
        <TabsList variant="underline" className="w-full min-w-max justify-start">
          {JOB_TABS.map((value) => {
            const { label, icon: Icon } = TAB[value];
            return (
              <TabsTab
                key={value}
                value={value}
                onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })}
                className="flex-none px-2 text-[13px] sm:text-[13px] @max-md:[&>svg]:hidden @md:px-2.5"
              >
                <Icon aria-hidden />
                {label}
              </TabsTab>
            );
          })}
        </TabsList>
      </div>
      <TabsPanel className="focus-ring-inset rounded-md" value="timeline" keepMounted>
        {timeline}
      </TabsPanel>
      <TabsPanel className="focus-ring-inset rounded-md" value="diff">{tab === "diff" ? <DiffTab job={job} view={view} onQuestion={onQuestion} lead={lead} /> : null}</TabsPanel>
      <TabsPanel className="focus-ring-inset rounded-md" value="files">
        {tab === "files" ? (
          <Column lead={lead}>
            <FilesTab job={job} />
          </Column>
        ) : null}
      </TabsPanel>
      <TabsPanel className="focus-ring-inset rounded-md" value="command" keepMounted>
        <Column lead={tab === "command" ? lead : null}>{command}</Column>
      </TabsPanel>
      <TabsPanel className="focus-ring-inset rounded-md" value="activity">
        <Column lead={lead}>{activity}</Column>
      </TabsPanel>
    </Tabs>
  );
}
