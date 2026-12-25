import { buildStepOf, type SandboxId, setupExcerpt, startScript, START_SETTLE_SECONDS, type TurnProgress } from "@factory/core";
import { loadPinnedRecipe } from "@factory/db";
import { driverHost } from "@factory/driver/host";
import { awaitDetached, detachedState, launchDetached, readDetachedLog } from "../detached";
import type { TurnDeps } from "./deps";
import { commandFiles } from "./setup-workspace";

const LAUNCH_SECONDS = 60;
const LOG_TAIL_BYTES = 64 * 1024;

export type Started = { kind: "ready"; problem: string | null } | { kind: "slice_over" };

/**
 * The pinned recipe's `start` commands, once per turn. They run after the sweep that ends what earlier work left running,
 * since the driver's own sweep would end them too. A failure does not fail the turn, which may be the one that repairs
 * the server: it is logged, and the agent and the timeline read it at the end of the turn's prompt.
 */
export async function runStartCommands(deps: TurnDeps, p: TurnProgress, sandboxId: SandboxId): Promise<Started> {
  if (p.setup.state === "none") return { kind: "ready", problem: null };
  const recipe = await loadPinnedRecipe(deps.db, p.setup.recipe);
  if (!recipe.start?.length) return { kind: "ready", problem: null };
  const files = commandFiles(deps, `${p.job.key}.start-${p.turn.id}`);
  const place = { files, limitSeconds: LAUNCH_SECONDS + recipe.start.length * START_SETTLE_SECONDS, graceSeconds: LAUNCH_SECONDS };
  let state = await detachedState(deps, sandboxId, place);
  while (state.kind !== "exited") {
    if (state.kind === "idle") {
      await driverHost(deps.sandboxes, sandboxId, deps.driver).sweep(p.turn.id);
      const script = startScript(recipe.start, `${deps.workspace.rootInSandbox}/${p.job.key}`, { user: deps.workspace.user });
      await launchDetached(deps, sandboxId, { ...place, script, env: null });
    }
    state = await awaitDetached(deps, sandboxId, place, deps.slice);
    if (state.kind !== "exited" && deps.slice.leftMs() <= 0) return { kind: "slice_over" };
  }
  if (state.exitCode === 0) return { kind: "ready", problem: null };
  const secrets = (await deps.repoSecrets(p.job.repo)).map((s) => s.value);
  const problem = `${buildStepOf(state.exitCode)}\n${setupExcerpt(await readDetachedLog(deps, sandboxId, files, LOG_TAIL_BYTES), recipe, secrets)}`;
  deps.log("the recipe's start commands failed", { turn: p.turn.id, exitCode: state.exitCode, problem });
  return { kind: "ready", problem };
}
