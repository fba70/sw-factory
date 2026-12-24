// The driver bundle inlines a markdown file it imports, so its unbundled source needs the same from Node in tests.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

registerHooks({
  load(url, context, next) {
    if (!url.split("?")[0].endsWith(".md")) return next(url, context);
    return { format: "module", source: `export default ${JSON.stringify(readFileSync(fileURLToPath(url), "utf8"))};`, shortCircuit: true };
  },
});
