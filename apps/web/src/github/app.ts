import { gitHubAppCredentials } from "@factory/db";
import { gitHubApp, type GitHubApp, gitHubFetch, type PrReader, prReader, RATE_LIMIT_RETRY } from "@factory/github";
import { db, sealingKey } from "../services";

/** The stored GitHub App as the dashboard calls it, or null when none is stored. */
export async function storedApp(): Promise<GitHubApp | null> {
  const credentials = await gitHubAppCredentials(db().db, sealingKey());
  return credentials ? gitHubApp(credentials, { fetch: gitHubFetch(process.env) }) : null;
}

const NO_RATE_LIMIT_WAIT = { ...RATE_LIMIT_RETRY, attempts: 1 };

export async function storedReader(): Promise<PrReader | null> {
  const credentials = await gitHubAppCredentials(db().db, sealingKey());
  return credentials ? prReader(credentials, gitHubFetch(process.env), NO_RATE_LIMIT_WAIT) : null;
}
