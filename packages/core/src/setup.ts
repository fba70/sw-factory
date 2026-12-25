export interface SetupFacts {
  gitHubAccount: boolean;
  keyBackedUp: boolean;
  gitHubApp: boolean;
  webhookSecret: boolean;
  providerConnected: boolean;
  gatewayKey: boolean;
  /** The deployment names the image job sandboxes start from. */
  agentImage: boolean;
  enabledRepo: boolean;
  anyJob: boolean;
  linear: SourceSetupState;
  slack: SourceSetupState;
}

/** A source connection as setup sees it: never saved, saved and being checked, refused, or working. */
export type SourceSetupState = "none" | "connecting" | "connected" | "failed";

export type SetupStepId = "sign_in" | "github_account" | "backup_key" | "github_app" | "install_app" | "provider" | "agent_image" | "repo" | "first_job" | "linear" | "slack";
export type SetupStepState = "done" | "todo";

export interface SetupStep {
  id: SetupStepId;
  title: string;
  state: SetupStepState;
  href?: string;
  /** The verb on the step's button, naming what the linked page does. */
  action?: string;
  detail?: string;
  optional?: boolean;
  /** A step left whose connection is saved: being checked, or refused. */
  phase?: "checking" | "failed";
  /** A step left that waits on an earlier one, so its page has nothing to do yet and it offers no action. */
  blocked?: true;
}

type Progress = { state: SetupStepState; detail?: string; phase?: "checking" | "failed"; blocked?: true };

const doneWhen = (done: boolean, todo: string): Progress => (done ? { state: "done" } : { state: "todo", detail: todo });

const SLACK: Record<SourceSetupState, Progress> = {
  none: { state: "todo", detail: "File jobs and answer questions from Slack." },
  connecting: { state: "todo", detail: "Checking the bot token with Slack.", phase: "checking" },
  failed: { state: "todo", detail: "The last check failed. The Slack page says why.", phase: "failed" },
  connected: { state: "done" },
};

const LINEAR: Record<SourceSetupState, Progress> = {
  none: { state: "todo", detail: "The factory label on an unstarted issue files a job." },
  connecting: { state: "todo", detail: "Checking the API key with Linear.", phase: "checking" },
  failed: { state: "todo", detail: "The last check failed. The Linear page says why.", phase: "failed" },
  connected: { state: "done" },
};

const STEPS: readonly { id: SetupStepId; title: string; href?: string; action?: string; optional?: boolean; progress: (facts: SetupFacts) => Progress }[] = [
  { id: "sign_in", title: "Sign in as the owner", progress: () => ({ state: "done" }) },
  {
    id: "github_account",
    title: "Connect your GitHub account",
    href: "/settings/account",
    action: "Connect GitHub",
    progress: (facts) => doneWhen(facts.gitHubAccount, "It proves which GitHub user you are, so the GitHub App is created under your account."),
  },
  {
    id: "backup_key",
    title: "Back up the encryption key",
    href: "/setup/encryption-key",
    action: "Back up key",
    progress: (facts) => doneWhen(facts.keyBackedUp, "The deployment holds the only copy. Without it, every sealed credential is lost."),
  },
  {
    id: "github_app",
    title: "Create the GitHub App",
    href: "/setup/github-app",
    action: "Create GitHub App",
    progress: (facts) =>
      facts.gitHubApp || facts.gitHubAccount ? doneWhen(facts.gitHubApp, "The factory pushes branches and opens PRs as this App.") : { state: "todo", detail: "Connect your GitHub account first.", blocked: true },
  },
  {
    id: "install_app",
    title: "Install the App on repositories",
    href: "/setup/github-app",
    action: "Install App",
    // The manifest has GitHub create the webhook, pointed here with a secret the callback stores, so the owner configures nothing.
    progress: (facts) => (facts.gitHubApp ? doneWhen(facts.webhookSecret, "Pick the repositories the factory may work on.") : { state: "todo", detail: "Create the GitHub App first.", blocked: true }),
  },
  {
    id: "provider",
    title: "Connect a provider",
    href: "/settings/harnesses",
    action: "Connect provider",
    progress: (facts) => doneWhen(facts.providerConnected || facts.gatewayKey, "An API key or a subscription login, or AI_GATEWAY_API_KEY in the deployment."),
  },
  { id: "agent_image", title: "Set the agent image", href: "/health", action: "Open Health", progress: (facts) => doneWhen(facts.agentImage, "Set FACTORY_SANDBOX_IMAGE in the deployment to the image job sandboxes start from.") },
  { id: "repo", title: "Add a repository", href: "/repos", action: "Add repository", progress: (facts) => doneWhen(facts.enabledRepo, "Any repository the GitHub App is installed on.") },
  { id: "first_job", title: "File the first job", href: "/", action: "File a job", progress: (facts) => doneWhen(facts.anyJob, "Describe a task on the dashboard home.") },
  { id: "linear", title: "Connect Linear", href: "/setup/linear", action: "Connect Linear", optional: true, progress: (facts) => LINEAR[facts.linear] },
  { id: "slack", title: "Connect Slack", href: "/setup/slack", action: "Connect Slack", optional: true, progress: (facts) => SLACK[facts.slack] },
];

export function setupChecklist(facts: SetupFacts): SetupStep[] {
  return STEPS.map(({ progress, ...step }) => ({ ...step, ...progress(facts) }));
}

/** The first required step left, which the setup page and Home point the owner at. Null once the factory is ready. */
export const nextSetupStep = (steps: readonly SetupStep[]): SetupStep | null => steps.find((step) => step.state === "todo" && !step.optional) ?? null;

export const setupRemaining = (steps: readonly SetupStep[]): number => steps.filter((step) => step.state === "todo" && !step.optional).length;
