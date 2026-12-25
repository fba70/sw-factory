/** Plays Vercel Cron: calls the run's timer route once a minute, as the cron job in apps/web/vercel.json does. */
import { setTimeout as sleep } from "node:timers/promises";

const [url, everyMs = "60000"] = process.argv.slice(2);
if (!url) throw new Error("usage: timer.ts <url> [every ms]");

for (;;) {
  const answer = await fetch(url, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }).then(
    async (response) => `${response.status} ${await response.text()}`,
    (error: unknown) => `failed: ${String(error)}`,
  );
  console.log(`${new Date().toISOString()} ${answer}`);
  await sleep(Number(everyMs));
}
