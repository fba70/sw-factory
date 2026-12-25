import { z } from "zod";

export interface Mail {
  to: string;
  subject: string;
  /** Plain paragraphs. The sender turns them into HTML and escapes them. */
  text: string[];
}

export type SendMail = (mail: Mail) => Promise<void>;

const SENDER_SETTINGS = "NYLAS_GRANT_ID or EMAIL_FROM";
const DEFAULT_API_URI = "https://api.us.nylas.com";
/** A mailbox send waits until the mail provider accepts it, so it takes longer than one from a domain. */
const SEND_TIMEOUT_MS = 30_000;

const SENDER = /^(?:"?([^"<>]*?)"?\s*<([^<>\s]+@[^<>\s]+)>|([^<>\s]+@[^<>\s]+))$/;

/** `SW FACTORY <codes@example.com>`, or the address alone. */
export function parseSender(from: string): { name: string; email: string } {
  const match = SENDER.exec(from.trim());
  const email = match?.[2] ?? match?.[3];
  if (!match || !email || !z.email().safeParse(email).success) throw new Error("EMAIL_FROM is not an email address.");
  return { name: match[1]?.trim() || "SW FACTORY", email };
}

/** The settings production needs before it may send a code. Development prints its mail instead. */
export const missingMailSettings = (env: Record<string, string | undefined>): string[] => {
  if (env.NODE_ENV !== "production") return [];
  return [...(env.NYLAS_API_KEY ? [] : ["NYLAS_API_KEY"]), ...(env.NYLAS_GRANT_ID || env.EMAIL_FROM ? [] : [SENDER_SETTINGS])];
};

const NylasError = z.object({ error: z.object({ type: z.string().regex(/^[\w.-]{1,80}$/) }) });

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Nylas's short name for the error, such as `unauthorized`. Its message stays out, because it can repeat an address. */
async function errorTypeOf(response: Response): Promise<string> {
  const body = NylasError.safeParse(await response.json().catch(() => null));
  return body.success ? ` (${body.data.error.type})` : "";
}

interface SendingRoute {
  path: string;
  /** Left out for a mailbox, which always sends as itself. */
  from?: { name: string; email: string };
  /** What an error names as the sender. */
  label: string;
}

/** A connected mailbox (a Nylas grant) wins over a verified domain, because its address is the one that really sends. */
function routeOf(env: Record<string, string | undefined>): SendingRoute | null {
  if (env.NYLAS_GRANT_ID) return { path: `/v3/grants/${encodeURIComponent(env.NYLAS_GRANT_ID.trim())}/messages/send`, label: "the connected mailbox" };
  if (!env.EMAIL_FROM) return null;
  const from = parseSender(env.EMAIL_FROM);
  const domain = from.email.slice(from.email.lastIndexOf("@") + 1);
  return { path: `/v3/domains/${encodeURIComponent(domain)}/messages/send`, from, label: domain };
}

function nylas(apiKey: string, { path, from, label }: SendingRoute, apiUri: string, fetchFn: typeof fetch): SendMail {
  const url = new URL(path, apiUri);
  return async ({ to, subject, text }) => {
    const response = await fetchFn(url, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ to: [{ email: to }], from, subject, body: text.map((line) => `<p>${escapeHtml(line)}</p>`).join("\n") }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Nylas answered ${response.status}${await errorTypeOf(response)} to a send from ${label}`);
    await response.body?.cancel();
  };
}

const toLog: SendMail = async ({ to, subject, text }) => console.info([`--- mail to ${to}: ${subject}`, ...text, "---"].join("\n"));

export function mailer(env: Record<string, string | undefined>, fetchFn: typeof fetch = fetch): SendMail {
  const missing = missingMailSettings(env);
  if (missing.length > 0) throw new Error(`Mail is not configured: set ${missing.join(", ")}.`);
  const route = routeOf(env);
  if (!env.NYLAS_API_KEY || !route) return toLog;
  return nylas(env.NYLAS_API_KEY, route, env.NYLAS_API_URI || DEFAULT_API_URI, fetchFn);
}

export const codeMail = (to: string, code: string, minutes: number): Mail => ({
  to,
  subject: `${code} is your sign-in code`,
  text: [`Your SW FACTORY sign-in code is ${code}.`, `It works once, for ${minutes} minutes. Nobody from the factory will ask you for it.`, "If you did not ask for a code, ignore this message."],
});

export const inviteMail = (to: string, signInUrl: string, invitedBy: string): Mail => ({
  to,
  subject: "You are invited to SW FACTORY",
  text: [`${invitedBy} invited you to SW FACTORY.`, `Open ${signInUrl} and sign in with this email address. The invite is open for seven days.`],
});
