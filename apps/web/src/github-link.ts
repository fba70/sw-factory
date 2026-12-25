import { GITHUB_CALLBACK_PATH, GITHUB_LINK_ERRORS } from "./auth";

/** What the account page says after GitHub sent the browser back. Better Auth names a failure in `error`, and a finished link has none. */
const ERRORS: Record<string, string> = {
  [GITHUB_LINK_ERRORS.other]: "You already have another GitHub account connected. Disconnect it first.",
  account_already_linked_to_different_user: "That GitHub account is connected to another factory user.",
  access_denied: "GitHub was not allowed to share your account, so nothing was connected.",
};

export const LINKED_PATH = "/settings/account?github=connected";
export const LINK_FAILED_PATH = "/settings/account?github=failed";

export function gitHubNotice({ github, error }: { github?: string | string[]; error?: string | string[] }): string | null {
  if (github === "connected") return "Your GitHub account is connected.";
  if (github !== "failed") return null;
  return (typeof error === "string" && Object.hasOwn(ERRORS, error) ? ERRORS[error] : undefined) ?? "GitHub did not confirm your account. Try again.";
}

/** The two addresses the owner registers on the GitHub OAuth app. */
export function oauthAppUrls(baseURL: string): { homepage: string; callback: string } {
  const { origin } = new URL(baseURL);
  return { homepage: origin, callback: `${origin}${GITHUB_CALLBACK_PATH}` };
}
