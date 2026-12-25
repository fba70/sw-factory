// The way in when mail is down: prints one sign-in code for FACTORY_OWNER_EMAIL. It needs the database, so only an operator can run it.
import { normalizeEmail, OWNER_EMAIL_SETTING } from "@factory/core";
import { createDatabase } from "@factory/db";
import { authConfig, CODE_LIFETIME_S, createAuth } from "../src/auth";

const config = authConfig({ ...process.env, NODE_ENV: "development" });
const email = normalizeEmail(config.ownerEmail ?? "");
if (email === null) throw new Error(`set ${OWNER_EMAIL_SETTING} to the owner's email address`);
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const database = createDatabase(url, 1);
try {
  const auth = createAuth(config, database.db, { sendMail: async () => {}, later: () => {} });
  const code = await auth.api.createVerificationOTP({ body: { email, type: "sign-in" } });
  console.info(`Open ${new URL("/sign-in", config.baseURL).href}, type ${email}, press "I have a code", then type ${code}. It works once, for ${CODE_LIFETIME_S / 60} minutes.`);
} finally {
  await database.end();
}
