// `pnpm --filter @repo/queue reset-local`: delete the app queues whose policy or partitioning no longer
// matches their definition (pg-boss can't change those), then create them again. **Their jobs are lost.**
// Local and test databases only; it refuses any other host.
import { parseArgs } from "node:util";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { resetLocalQueues } from "../reset.ts";

const { values } = parseArgs({
  options: { all: { type: "boolean" }, "dry-run": { type: "boolean" } },
});
loadRootEnvFile();
const { DIRECT_URL } = loadEnv(["databaseDirect"]);
try {
  const result = await resetLocalQueues(DIRECT_URL, {
    all: values.all,
    dryRun: values["dry-run"],
  });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
