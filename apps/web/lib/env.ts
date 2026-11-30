import { type Env, EnvError, type EnvGroup, loadEnv, logLine } from "@repo/core";

/**
 * For a route that writes: its environment, or the 503 to answer with. A missing secret closes the route,
 * as `proxy.ts` closes the console without a passcode. The log line names the groups, never a value.
 */
export function routeEnv<const G extends EnvGroup>(
  groups: readonly G[],
): { ok: true; env: Env<G> } | { ok: false; response: Response } {
  try {
    return { ok: true, env: loadEnv(groups) };
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    console.error(logLine({ msg: "route not configured", groups }));
    return {
      ok: false,
      response: Response.json(
        { error: "not_configured" },
        { status: 503, headers: { "cache-control": "no-store" } },
      ),
    };
  }
}
