import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
export const DIST = `${PACKAGE}dist`;

const ENTRIES = { "driver.mjs": "src/bin/main.ts", "report-mcp.mjs": "src/report-mcp/main.ts" } as const;
export const LENS = { name: "lens.mjs", entry: "src/bin/lens-main.ts" } as const;

/** A bundled CommonJS dependency calls `require` for Node's own modules, which an ES module does not have. */
const REQUIRE_FOR_COMMONJS = 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);';

async function bundle(entry: string, minify: boolean): Promise<string> {
  const result = await build({
    entryPoints: [`${PACKAGE}${entry}`],
    absWorkingDir: PACKAGE,
    bundle: true,
    write: false,
    platform: "node",
    target: "node24",
    format: "esm",
    minify,
    loader: { ".md": "text" },
    logLevel: "silent",
    banner: { js: REQUIRE_FOR_COMMONJS },
  });
  const [output] = result.outputFiles;
  if (!output) throw new Error(`bundling ${entry} produced nothing`);
  return output.text;
}

export async function buildDriver(outDir = DIST): Promise<string> {
  mkdirSync(outDir, { recursive: true });
  const hash = createHash("sha256");
  for (const [name, entry] of Object.entries(ENTRIES)) {
    const code = await bundle(entry, false);
    writeFileSync(`${outDir}/${name}`, code);
    hash.update(name).update("\0").update(code).update("\0");
  }
  writeFileSync(`${outDir}/${LENS.name}`, await bundle(LENS.entry, true));
  return hash.digest("hex").slice(0, 12);
}

export const BUILD_SCRIPT = fileURLToPath(import.meta.url);

if (import.meta.main) {
  const outDir = process.argv[2] ?? DIST;
  const sha = await buildDriver(outDir);
  console.log(`driver bundle ${sha} in ${outDir}: ${[...Object.keys(ENTRIES), LENS.name].map((name) => `${name} ${readFileSync(`${outDir}/${name}`).length} B`).join(", ")}`);
}
