import { errorText, logLine } from "@repo/core";
import type { PrismaClient } from "@repo/db";
import { forgiveRateLimit, type RateLimitOptions, rateLimit } from "../rate-limit.ts";
import { adminAccess } from "./auth.ts";

/**
 * The passcode in front of the console pages, with failed attempts limited per client address (ADR 0012).
 * An attempt is counted **before** the passcode is compared and given back when it was right, so guesses
 * sent at once can't all be compared, and once the limit is spent even the right passcode waits. A request
 * with no credentials (a browser's first one) is no guess and costs no database call.
 *
 * Returns the answer that refuses the request, or null to let it through.
 */
export async function consoleGate(
  request: Request,
  passcode: string | undefined,
  prisma: () => PrismaClient,
  options: RateLimitOptions = {},
): Promise<Response | null> {
  const authorization = request.headers.get("authorization");
  const access = adminAccess(authorization, passcode);
  if (access === "not_configured") {
    return new Response("The console is not configured: ADMIN_PASSCODE is unset.", { status: 503 });
  }
  const ask = () =>
    new Response("Admin passcode required.", {
      status: 401,
      headers: { "www-authenticate": 'Basic realm="console", charset="UTF-8"' },
    });
  if (!authorization) return ask();
  // One instant for both writes, so the attempt is given back to the window that counted it.
  const at = options.now?.() ?? Date.now();
  const same = { ...options, now: () => at };
  try {
    const db = prisma();
    const limited = await rateLimit(db, request, "console_auth", same);
    if (limited) return limited;
    if (access !== "ok") return ask();
    await forgiveRateLimit(db, request, "console_auth", same);
    return null;
  } catch (error) {
    // Without the count a guess can't be bounded, so the console stays shut.
    console.error(logLine({ msg: "console gate failed", error: errorText(error, 300) }));
    return new Response("The console is unavailable.", { status: 503 });
  }
}
