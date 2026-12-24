import { recordedScreenshot } from "@factory/db";
import { storedReader } from "../../../../../../github/app";
import { screenshotResponse } from "../../../../../../jobs/screenshot-route";
import { principalFrom } from "../../../../../../principal";
import { db } from "../../../../../../services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string; blob: string }> }): Promise<Response> {
  return screenshotResponse(request, await params, {
    principal: principalFrom,
    recorded: (job, blob) => recordedScreenshot(db().db, job, blob),
    async blob(repo, sha, maxBytes) {
      const reader = await storedReader();
      if (!reader) throw new Error("no GitHub App is stored");
      return reader.blob(repo, sha, maxBytes);
    },
    log: (msg, fields) => console.error(JSON.stringify({ level: "warn", component: "screenshots", msg, ...fields })),
  });
}
