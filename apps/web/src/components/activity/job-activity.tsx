"use client";

import type { Activity } from "@factory/events";
import { HistoryIcon } from "lucide-react";
import { EmptyPane } from "@/components/empty-pane";
import { ActivityList } from "./activity-list";

export function JobActivity({ activity }: { activity: readonly Activity[] }) {
  if (activity.length === 0) return <EmptyPane size="inline" icon={HistoryIcon} title="No activity yet" body="What people do on this job shows up here." />;
  return <ActivityList entries={activity.toReversed()} label="Job activity" />;
}
