import { hasBearer } from "../../../../bearer";
import { runTimer } from "../../../../pipeline/timer";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Vercel Cron calls this each minute, at least once: a second call in a minute returns the first one's run. */
export async function GET(request: Request): Promise<Response> {
  if (!hasBearer(request.headers, process.env.CRON_SECRET)) return new Response("Only the timer may call this.", { status: 401 });
  const result = await runTimer(new Date());
  console.info(JSON.stringify({ level: "info", component: "cron", msg: result.started ? "reconcile started" : "nothing due", ...result }));
  return Response.json(result);
}
