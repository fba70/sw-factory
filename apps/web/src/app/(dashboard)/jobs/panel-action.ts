"use server";

import { JobId } from "@factory/core";
import { requirePrincipal } from "../../../principal";
import { jobPanelContent, type PanelResult } from "./job-panel-content";

/** The side panel's body for one job, so walking the list loads only the panel and not the whole page. */
export async function loadJobPanel(job: string): Promise<PanelResult> {
  await requirePrincipal();
  const id = JobId.parse(job);
  return jobPanelContent(id, new Date());
}
