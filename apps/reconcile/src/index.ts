import { createDatabase, directAddress } from "@factory/db";
import { connectPlatform } from "@factory/sandbox";
import { tick } from "./tick";

const platform = connectPlatform(process.env, "the reconcile cron", ["DATABASE_URL"]);
const database = createDatabase(directAddress(process.env), 1);
try {
  const result = await tick(await platform.tasks(), database.db, new Date());
  console.info(JSON.stringify({ level: "info", component: "reconcile-cron", msg: result.started ? "reconcile started" : "nothing due", ...result }));
} finally {
  await database.end();
}
