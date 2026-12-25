import { codeRefusal, decideSignIn, describeRefusal, type OwnerBinding, type Principal, principalOf, type SignInDecision, type SignInRefusal } from "@factory/core";
import { type Db, endSessionsOf, GITHUB_PROVIDER, gitHubAccountOf, joinMember, schema, seatFor } from "@factory/db";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { emailOTP } from "better-auth/plugins";
import { eq, sql } from "drizzle-orm";
import { after } from "next/server";
import { codeMail, mailer, missingMailSettings, type SendMail } from "./email";
import { db } from "./services";

const REQUIRED = ["BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"] as const;

export interface AuthConfig {
  secret: string;
  baseURL: string;
  github: { clientId: string; clientSecret: string };
  ownerEmail: string | undefined;
}

export function authConfig(env: Record<string, string | undefined>): AuthConfig {
  const missing: string[] = [...REQUIRED.filter((name) => !env[name]), ...missingMailSettings(env)];
  if (missing.length > 0) throw new Error(`Sign-in is not configured: set ${missing.join(", ")}.`);
  const value = (name: (typeof REQUIRED)[number]) => env[name] ?? "";
  return {
    secret: value("BETTER_AUTH_SECRET"),
    baseURL: value("BETTER_AUTH_URL"),
    github: { clientId: value("GITHUB_CLIENT_ID"), clientSecret: value("GITHUB_CLIENT_SECRET") },
    ownerEmail: env.FACTORY_OWNER_EMAIL,
  };
}

const DECIDE_ATTEMPTS = 3;

export type Authorized = Extract<SignInDecision, { kind: "allow" | "refuse" }>;

const log = (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => (level === "error" ? console.error : console.warn)(JSON.stringify({ level, component: "auth", msg, ...fields }));

/** `user.email` is proven: only a code sent to an address creates a user or a session for it. */
export async function decideAndRecordSignIn(database: Db, ownerEmail: string | undefined, user: { id: string; email: string }): Promise<Authorized> {
  for (let attempt = 1; ; attempt++) {
    const [binding = null] = await database.select({ userId: schema.ownerBinding.userId, email: schema.ownerBinding.email }).from(schema.ownerBinding);
    const seat = await seatFor(database, user.email);
    const decision = decideSignIn({ email: user.email, userId: user.id, ownerEmail, binding, seat, now: new Date() });
    if (decision.kind === "refuse") log("warn", "sign-in refused", { reason: decision.refusal.reason, userId: user.id });
    if (decision.kind === "allow" || decision.kind === "refuse") return decision;
    if (decision.kind === "join" && (await joinMember(database, decision)) === "joined") {
      log("info", "member joined", { userId: decision.userId });
      return { kind: "allow", role: decision.role };
    }
    if (decision.kind === "bind" && (await compareAndSetBinding(database, binding, decision.binding))) {
      if (binding) log("warn", "owner rebound", { from: binding.userId, to: decision.binding.userId });
      if (binding && binding.userId !== decision.binding.userId) await endSessionsOf(database, binding.userId);
      return { kind: "allow", role: decision.role };
    }
    if (attempt === DECIDE_ATTEMPTS) throw new Error("The owner binding or the seat kept changing while signing in.");
  }
}

async function compareAndSetBinding(database: Db, current: OwnerBinding | null, next: OwnerBinding): Promise<boolean> {
  const t = schema.ownerBinding;
  const written = await database
    .insert(t)
    .values(next)
    .onConflictDoUpdate({
      target: t.singleton,
      set: { ...next, boundAt: sql`now()` },
      setWhere: current ? sql`${t.userId} = ${current.userId} and ${t.email} = ${current.email}` : sql`false`,
    })
    .returning({ userId: t.userId });
  return written.length > 0;
}

export type UserAdmission = { kind: "admitted"; principal: Principal } | { kind: "refused"; refusal: SignInRefusal };

export type Admission = { kind: "admitted"; principal: Principal; sessionId: string } | { kind: "signed_out" } | { kind: "refused"; refusal: SignInRefusal };

export type NotAdmitted = Exclude<Admission, { kind: "admitted" }>;

const REFUSAL_REASONS: Record<SignInRefusal["reason"], true> = { not_invited: true, invite_expired: true, owner_not_configured: true };

export const isRefusalReason = (code: unknown): code is SignInRefusal["reason"] => typeof code === "string" && Object.hasOwn(REFUSAL_REASONS, code);

export function deniedPath(denial: NotAdmitted): string {
  return denial.kind === "signed_out" ? "/sign-in" : `/sign-in/error?error=${denial.refusal.reason}`;
}

export const GITHUB_CALLBACK_PATH = "/api/auth/callback/github";

/** Everything else Better Auth offers is reached only from server code, through `auth().api`. */
export const HTTP_AUTH_ROUTES: readonly string[] = [GITHUB_CALLBACK_PATH];

export const CODE_LIFETIME_S = 300;
const CODE_TRIES = 3;

/** GitHub users who refuse a link: one already holds the user's place, or GitHub sent no usable profile. */
export const GITHUB_LINK_ERRORS = { other: "github_already_connected", notALink: "github_does_not_sign_in" } as const;

const WITHOUT_TOKENS = { accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null };
const discardOAuthTokens = async <A extends object>(account: A) => ({ data: { ...account, ...WITHOUT_TOKENS } });

const refused = (refusal: SignInRefusal) => ({ error: refusal.reason, errorDescription: describeRefusal(refusal) });

export interface AuthDeps {
  sendMail: SendMail;
  /** Runs work after the response went out, so its time tells a stranger nothing about an address. */
  later: (work: () => Promise<void>) => void;
}

export function createAuth(config: AuthConfig, database: Db, { sendMail, later }: AuthDeps) {
  const refusalOf = async (email: string) => codeRefusal({ email, ownerEmail: config.ownerEmail, seat: await seatFor(database, email), now: new Date() });

  async function deliverCode(email: string, code: string): Promise<void> {
    try {
      const refusal = await refusalOf(email);
      if (refusal) return log("warn", "no sign-in code sent", { reason: refusal.reason, email });
      await sendMail(codeMail(email, code, CODE_LIFETIME_S / 60));
      log("info", "sign-in code handed to the mail service", { email });
    } catch (error) {
      log("error", "a sign-in code could not be sent", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  async function decide(user: { id: string; email: string }): Promise<UserAdmission> {
    const decision = await decideAndRecordSignIn(database, config.ownerEmail, user);
    if (decision.kind === "allow") return { kind: "admitted", principal: principalOf(user, decision.role) };
    await endSessionsOf(database, user.id);
    return { kind: "refused", refusal: decision.refusal };
  }

  async function admitUser(userId: string): Promise<UserAdmission> {
    const [user] = await database.select({ id: schema.users.id, email: schema.users.email }).from(schema.users).where(eq(schema.users.id, userId));
    if (!user) throw new Error(`No user ${userId} to admit.`);
    return decide(user);
  }

  const betterAuthInstance = betterAuth({
    secret: config.secret,
    baseURL: config.baseURL,
    database: drizzleAdapter(database, { provider: "pg", schema: schema.authTables }),
    telemetry: { enabled: false },
    onAPIError: { errorURL: "/sign-in/error" },
    disabledPaths: ["/sign-in/social"],
    account: {
      additionalFields: { login: { type: "string", required: false } },
      // GitHub is a connection of a signed-in user. It is trusted only for that link, whose account may use another email.
      accountLinking: { disableImplicitLinking: true, allowDifferentEmails: true, trustedProviders: [GITHUB_PROVIDER] },
    },
    // The routes a stranger can call are server actions, which `sign-in.ts` limits in the database.
    rateLimit: { enabled: false },
    user: {
      // Gates creating a user and linking an account, so a refusal leaves neither behind.
      validateUserInfo: async ({ user, source }) => {
        if (source.method === "oauth") {
          if (source.action !== "link-account" || source.oauth?.providerId !== GITHUB_PROVIDER || !user.id) return { error: GITHUB_LINK_ERRORS.notALink };
          const held = await gitHubAccountOf(database, String(user.id));
          const profileId = source.oauth.profile?.id;
          return held && String(held.gitHubId) !== String(profileId) ? { error: GITHUB_LINK_ERRORS.other } : undefined;
        }
        const refusal = await refusalOf(String(user.email));
        return refusal ? refused(refusal) : undefined;
      },
    },
    socialProviders: {
      github: {
        clientId: config.github.clientId,
        clientSecret: config.github.clientSecret,
        disableImplicitSignUp: true,
        disableSignUp: true,
        disableDefaultScope: true,
        scope: ["read:user"],
        mapProfileToUser: ({ login }) => ({ login }),
        getAccountFields: (_tokens, profile) => ({ login: (profile as { login?: string }).login }),
      },
    },
    databaseHooks: {
      account: {
        create: { before: discardOAuthTokens },
        update: { before: discardOAuthTokens },
      },
      // Every way to a session passes the admission rule here.
      session: {
        create: {
          before: async (session) => {
            const admission = await admitUser(session.userId);
            if (admission.kind === "refused") throw new APIError("FORBIDDEN", { code: admission.refusal.reason, message: describeRefusal(admission.refusal) });
          },
        },
      },
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: CODE_LIFETIME_S,
        allowedAttempts: CODE_TRIES,
        storeOTP: "hashed",
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type === "sign-in") later(() => deliverCode(email, otp));
        },
      }),
      nextCookies(),
    ],
  });

  const handler = (request: Request): Promise<Response> =>
    HTTP_AUTH_ROUTES.includes(new URL(request.url).pathname) ? betterAuthInstance.handler(request) : Promise.resolve(new Response("Not found.", { status: 404 }));

  async function admit(headers: Headers): Promise<Admission> {
    const session = await betterAuthInstance.api.getSession({ headers });
    if (!session) return { kind: "signed_out" };
    const admission = await decide(session.user);
    return admission.kind === "admitted" ? { ...admission, sessionId: session.session.id } : admission;
  }

  return { ...betterAuthInstance, handler, admit, admitUser };
}

export type Auth = ReturnType<typeof createAuth>;

let instance: Auth | undefined;

export function auth(): Auth {
  instance ??= createAuth(authConfig(process.env), db().db, { sendMail: mailer(process.env), later: (work) => after(work) });
  return instance;
}
