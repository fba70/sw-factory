/** Plays Nylas for one run: takes the dashboard's send calls on a loopback port and appends each mail to a file. Usage: fake-mail.ts <port> <file> */
import { appendFileSync } from "node:fs";
import type { SentMail } from "./people";
import { serveOn } from "./run";

const [port, file] = process.argv.slice(2);
if (!port || !file) throw new Error("usage: fake-mail.ts <port> <file>");

type Send = { to: { email: string }[]; from: { name: string; email: string }; subject: string; body: string };

await serveOn(Number(port), async (request) => {
  if (request.method !== "POST" || !/^\/v3\/domains\/[^/]+\/messages\/send$/.test(new URL(request.url).pathname)) return new Response("Not found.", { status: 404 });
  if (!request.headers.get("authorization")?.startsWith("Bearer ")) return new Response("Unauthorized.", { status: 401 });
  const { to, from, subject, body } = (await request.json()) as Send;
  for (const { email } of to) appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), to: email, from: `${from.name} <${from.email}>`, subject, body } satisfies SentMail)}\n`, { mode: 0o600 });
  return Response.json({ data: { id: "verify" } });
});
console.log(`fake mail on :${port}`);
