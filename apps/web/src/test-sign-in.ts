import { type Db, schema } from "@factory/db";
import { type Auth, type AuthConfig, createAuth } from "./auth";
import type { Mail } from "./email";
import { type CodeSignIn, requestCode, signInWithCode } from "./sign-in";

export const TEST_BASE = "http://factory.test";
export const OWNER_EMAIL = "octocat@example.com";
export const MEMBER_EMAIL = "hubot@example.com";

export const TEST_AUTH: AuthConfig = {
  secret: "test-secret-at-least-thirty-two-characters",
  baseURL: TEST_BASE,
  github: { clientId: "dummy-client-id", clientSecret: "dummy-client-secret" },
  ownerEmail: OWNER_EMAIL,
};

export interface TestAuth {
  auth: Auth;
  db: Db;
  /** Every mail sent so far. */
  mails: Mail[];
  /** Resolves once the work left for after the response is done. */
  settled: () => Promise<void>;
}

export function testAuth(db: Db, config: Partial<AuthConfig> = {}): TestAuth {
  const mails: Mail[] = [];
  let work = Promise.resolve();
  const auth = createAuth({ ...TEST_AUTH, ...config }, db, {
    sendMail: async (mail) => {
      mails.push(mail);
    },
    later: (task) => {
      work = work.then(task);
    },
  });
  return { auth, db, mails, settled: () => work };
}

let client = 0;
/** Each sign-in comes from its own address, so only a test about the limits meets them. */
const freshClient = () => new Headers({ "x-forwarded-for": `10.1.${Math.floor(++client / 250)}.${client % 250}` });

const cookiesOf = (response: Response) => response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");

/** Asks for a code and returns the one mailed, or null when none was. */
export async function codeFor({ auth, db, mails, settled }: TestAuth, email: string, headers = freshClient()): Promise<string | null> {
  const before = mails.length;
  const asked = await requestCode(auth, db, { email, headers });
  if (asked !== "requested") throw new Error(`the code request was ${asked}`);
  await settled();
  const [mail] = mails.slice(before);
  return mail ? (/\d{6}/.exec(mail.subject)?.[0] ?? null) : null;
}

export const enter = ({ auth, db }: TestAuth, email: string, code: string, headers = freshClient()): Promise<CodeSignIn> => signInWithCode(auth, db, { email, code, headers });

/** Signs in with a mailed code and returns the session cookie. It forgets the limits first, so a suite can sign in as often as it needs. */
export async function signIn(site: TestAuth, email: string = OWNER_EMAIL): Promise<string> {
  await site.db.delete(schema.rateLimits);
  const code = await codeFor(site, email);
  if (code === null) throw new Error(`no code was mailed to ${email}`);
  const response = await site.auth.api.signInEmailOTP({ body: { email, otp: code }, headers: freshClient(), asResponse: true });
  if (response.status !== 200) throw new Error(`sign-in answered ${response.status}: ${await response.text()}`);
  return cookiesOf(response);
}

export type GitHubProfile = { id: number; login: string; name: string; email: string | null; avatar_url: string };
export const OCTOCAT: GitHubProfile = { id: 583231, login: "octocat", name: "The Octocat", email: null, avatar_url: "https://avatars.example/octocat" };
export const HUBOT: GitHubProfile = { id: 480938, login: "hubot", name: "Hubot", email: "someone-else@example.com", avatar_url: "https://avatars.example/hubot" };

/** GitHub as a token with only `read:user` sees it: the list of email addresses is refused. */
function fakeGitHub(profile: GitHubProfile) {
  const realFetch = globalThis.fetch;
  const routes: Record<string, () => Response> = {
    "https://github.com/login/oauth/access_token": () => Response.json({ access_token: `token-${profile.id}`, token_type: "bearer", scope: "read:user" }),
    "https://api.github.com/user": () => Response.json(profile),
    "https://api.github.com/user/emails": () => Response.json({ message: "Not Found" }, { status: 404 }),
  };
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    const route = routes[url.split("?")[0] ?? ""];
    return route ? route() : realFetch(input, init);
  }, realFetch);
  return () => {
    globalThis.fetch = realFetch;
  };
}

/** Connects a GitHub account as the account page does. `whileAtGitHub` runs before GitHub calls back. */
export async function connectGitHub({ auth }: TestAuth, cookie: string, profile: GitHubProfile, whileAtGitHub?: () => Promise<void>) {
  const restore = fakeGitHub(profile);
  try {
    const start = await auth.api.linkSocialAccount({
      body: { provider: "github", callbackURL: "/settings/account?github=connected", errorCallbackURL: "/settings/account?github=failed" },
      headers: new Headers({ cookie, origin: TEST_BASE }),
      asResponse: true,
    });
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state") ?? "";
    await whileAtGitHub?.();
    const callback = await auth.handler(callbackRequest(state, [cookie, cookiesOf(start)].join("; "), profile.id));
    return { authorizeUrl: new URL(url), location: callback.headers.get("location") ?? "", cookie: cookiesOf(callback) };
  } finally {
    restore();
  }
}

export const callbackRequest = (state: string, cookie: string, code: number | string = "x") =>
  new Request(`${TEST_BASE}/api/auth/callback/github?code=code-${code}&state=${encodeURIComponent(state)}`, { headers: { cookie } });

/** A GitHub sign-in as an attacker would want it: started through the server API, since no route or page starts one. */
export async function tryGitHubSignIn({ auth }: TestAuth, profile: GitHubProfile) {
  const restore = fakeGitHub(profile);
  try {
    const start = await auth.api.signInSocial({ body: { provider: "github", callbackURL: "/" }, headers: new Headers({ origin: TEST_BASE }), asResponse: true });
    const { url } = (await start.json()) as { url: string };
    const callback = await auth.handler(callbackRequest(new URL(url).searchParams.get("state") ?? "", cookiesOf(start), profile.id));
    return { location: callback.headers.get("location") ?? "", cookie: cookiesOf(callback) };
  } finally {
    restore();
  }
}
