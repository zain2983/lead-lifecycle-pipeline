import { redactText } from "@repo/core";
import { CONNECT_RETRY_DELAYS_MS, isTransientConnectError } from "@repo/db";
import type { PgBoss } from "pg-boss";

export interface StartOptions {
  /** Pauses between attempts; one attempt more than there are pauses. */
  delaysMs?: readonly number[];
  log?: (line: string) => void;
}

/**
 * `boss.start()` with the same connect retry as `createPgPool` (docs/evidence/phase-1/supabase-tls,
 * "Dropped connections"): pg-boss opens its own pool, which doesn't have it. `make` returns a fresh,
 * unstarted instance, so every attempt starts clean. Only a connection dropped during setup is retried;
 * a server's answer (wrong password, old schema) is thrown at once.
 */
export async function startBossWithRetry(
  make: () => PgBoss,
  options: StartOptions = {},
): Promise<PgBoss> {
  const delays = options.delaysMs ?? CONNECT_RETRY_DELAYS_MS;
  const log = options.log ?? ((line: string) => console.warn(redactText(line)));
  for (let attempt = 0; ; attempt++) {
    const boss = make();
    try {
      await boss.start();
      return boss;
    } catch (error) {
      await boss.stop({ graceful: false }).catch(() => {});
      const delay = delays[attempt];
      if (delay === undefined || !isTransientConnectError(error)) throw error;
      // The code or fixed text only: other error messages can carry the server's address.
      const { code, message } = error as Error & { code?: string };
      log(`[pg-boss] connection dropped during start (${code ?? message}), retrying`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
