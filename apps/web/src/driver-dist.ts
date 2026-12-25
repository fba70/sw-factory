import { existsSync } from "node:fs";
import { join } from "node:path";

/** Where the built driver files are. The server runs in apps/web or in the repo root, and a bundled module has no stable import.meta.url. */
export function driverDist(cwd = process.cwd()): string {
  const candidates = [join(cwd, "packages/driver/dist"), join(cwd, "../../packages/driver/dist")];
  const found = candidates.find((dir) => existsSync(join(dir, "lens.mjs")));
  if (!found) throw new Error(`lens.mjs is in none of ${candidates.join(", ")}; run pnpm run build:driver`);
  return found;
}
