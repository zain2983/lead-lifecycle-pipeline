/**
 * `Retry-After`, as every destination client reads it (RFC 9110, section 10.2.3): whole seconds, or an HTTP
 * date. A value that is neither, or that asks for no wait, is ignored. A longer wait than a day is cut to a
 * day, so a nonsense header can't park a job for good.
 */
export const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

export function retryAfterMs(
  value: string | null | undefined,
  now: number = Date.now(),
): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  let wait: number;
  if (/^\d+$/.test(text)) wait = Number(text) * 1000;
  // An HTTP date names its month; `Date.parse` alone would also read "-5" or "1.5".
  else if (/[A-Za-z]{3}/.test(text)) wait = Date.parse(text) - now;
  else return undefined;
  return Number.isFinite(wait) && wait > 0 ? Math.min(wait, MAX_RETRY_AFTER_MS) : undefined;
}

/** `{ retryAfterMs }` from an answer's headers, or nothing: for spreading into an outcome. */
export function retryAfterOf(headers: Headers, now?: number): { retryAfterMs?: number } {
  const wait = retryAfterMs(headers.get("retry-after"), now);
  return wait === undefined ? {} : { retryAfterMs: wait };
}
