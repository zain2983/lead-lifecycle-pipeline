// Operations CLI: `pnpm ops <command>`. Spike A adds `sweep --once`; Phase 4 adds `queues` and `replay`;
// Phase 13's commands are in ops/phase13.ts, which hands the rest to ops/main.ts.
import { dispatch } from "../ops/phase13.ts";

process.exitCode = await dispatch(process.argv.slice(2));
