import { tmpdir } from "node:os";
import { join } from "node:path";

/** Where the local workflow server keeps its sandboxes on disk. The server and the dashboard's local Lens both call this, so they read the same directories. An empty value counts as unset. */
export const localSandboxRoot = (env: Record<string, string | undefined>): string => env.FACTORY_LOCAL_SANDBOX_ROOT || join(tmpdir(), "factory-local-sandboxes");
