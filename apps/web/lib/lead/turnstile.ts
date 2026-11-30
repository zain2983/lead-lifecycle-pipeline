/**
 * Cloudflare Turnstile's server check
 * (https://developers.cloudflare.com/turnstile/get-started/server-side-validation/, read 2026-11-30).
 * A token is single use and lives 300 seconds. No answer is `unknown`, never `failed`.
 */
export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileResult =
  | { outcome: "passed" }
  /** Cloudflare's own error codes, as they came back. */
  | { outcome: "failed"; errorCodes: string[] }
  | { outcome: "unknown"; reason: string };

export type TurnstileVerifier = (token: string) => Promise<TurnstileResult>;

/** Cloudflare's published dummy secrets: they accept any dummy token, so never in production. */
export function isDummySecret(secret: string): boolean {
  return /^[123]x0{30,}AA$/.test(secret);
}

export function turnstileVerifier(
  secret: string,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): TurnstileVerifier {
  const send = options.fetch ?? fetch;
  return async (token) => {
    try {
      const response = await send(SITEVERIFY_URL, {
        method: "POST",
        body: new URLSearchParams({ secret, response: token }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 4_000),
      });
      const body = (await response.json()) as { success?: unknown; "error-codes"?: unknown };
      if (body.success === true) return { outcome: "passed" };
      if (body.success === false) {
        const codes = body["error-codes"];
        return { outcome: "failed", errorCodes: Array.isArray(codes) ? codes.map(String) : [] };
      }
      return { outcome: "unknown", reason: `siteverify answered ${response.status}` };
    } catch (error) {
      return { outcome: "unknown", reason: error instanceof Error ? error.name : "no answer" };
    }
  };
}
