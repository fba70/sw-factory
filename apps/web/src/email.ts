import { z } from "zod";

export interface Mail {
  to: string;
  subject: string;
  /** Plain paragraphs. The sender turns them into HTML and escapes them. */
  text: string[];
}

export type SendMail = (mail: Mail) => Promise<void>;

const REQUIRED = ["NYLAS_API_KEY", "EMAIL_FROM"] as const;
const DEFAULT_API_URI = "https://api.us.nylas.com";
const SEND_TIMEOUT_MS = 10_000;

const SENDER = /^(?:"?([^"<>]*?)"?\s*<([^<>\s]+@[^<>\s]+)>|([^<>\s]+@[^<>\s]+))$/;

/** `Marshal Factory <codes@example.com>`, or the address alone. */
export function parseSender(from: string): { name: string; email: string } {
  const match = SENDER.exec(from.trim());
  const email = match?.[2] ?? match?.[3];
  if (!match || !email || !z.email().safeParse(email).success) throw new Error("EMAIL_FROM is not an email address.");
  return { name: match[1]?.trim() || "Marshal Factory", email };
}

/** The settings production needs before it may send a code. Development prints its mail instead. */
export const missingMailSettings = (env: Record<string, string | undefined>): string[] => (env.NODE_ENV === "production" ? REQUIRED.filter((name) => !env[name]) : []);

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Nylas Transactional Send: one call from the verified domain of the sender, with no mailbox connected. */
function nylas(apiKey: string, from: { name: string; email: string }, apiUri: string, fetchFn: typeof fetch): SendMail {
  const domain = from.email.slice(from.email.lastIndexOf("@") + 1);
  const url = new URL(`/v3/domains/${encodeURIComponent(domain)}/messages/send`, apiUri);
  return async ({ to, subject, text }) => {
    const response = await fetchFn(url, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ to: [{ email: to }], from, subject, body: text.map((line) => `<p>${escapeHtml(line)}</p>`).join("\n") }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Nylas answered ${response.status} to a send from ${domain}`);
    await response.body?.cancel();
  };
}

const toLog: SendMail = async ({ to, subject, text }) => console.info([`--- mail to ${to}: ${subject}`, ...text, "---"].join("\n"));

export function mailer(env: Record<string, string | undefined>, fetchFn: typeof fetch = fetch): SendMail {
  const missing = missingMailSettings(env);
  if (missing.length > 0) throw new Error(`Mail is not configured: set ${missing.join(", ")}.`);
  if (!env.NYLAS_API_KEY || !env.EMAIL_FROM) return toLog;
  return nylas(env.NYLAS_API_KEY, parseSender(env.EMAIL_FROM), env.NYLAS_API_URI || DEFAULT_API_URI, fetchFn);
}

export const codeMail = (to: string, code: string, minutes: number): Mail => ({
  to,
  subject: `${code} is your sign-in code`,
  text: [`Your Marshal Factory sign-in code is ${code}.`, `It works once, for ${minutes} minutes. Nobody from the factory will ask you for it.`, "If you did not ask for a code, ignore this message."],
});

export const inviteMail = (to: string, signInUrl: string, invitedBy: string): Mail => ({
  to,
  subject: "You are invited to Marshal Factory",
  text: [`${invitedBy} invited you to a Marshal Factory.`, `Open ${signInUrl} and sign in with this email address. The invite is open for seven days.`],
});
