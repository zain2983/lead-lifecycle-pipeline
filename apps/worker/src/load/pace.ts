/**
 * How fast the mock HubSpot was called, measured where the limit would apply: at the arriving end. The
 * harness's own set-up and sales writes aren't counted.
 */
export interface Pace {
  requests: number;
  /** The most arrivals in any one second, and in any ten, sliding. */
  maxPer1s: number;
  maxPer10s: number;
  rateLimitedAnswers: number;
  /**
   * Requests that arrived while a 429's `Retry-After` was still running (after a quarter second, for those
   * already on their way). Meaningful with one worker process: another process hasn't seen that answer.
   */
  duringAskedWait: number;
}

const IN_FLIGHT_MS = 250;

/** The most of `times` (ascending) inside any half-open window of `windowMs`. */
export function maxInWindow(times: readonly number[], windowMs: number): number {
  let most = 0;
  let first = 0;
  for (let last = 0; last < times.length; last++) {
    while ((times[last] as number) - (times[first] as number) >= windowMs) first++;
    most = Math.max(most, last - first + 1);
  }
  return most;
}

export function createPace(now: () => number = () => performance.now()) {
  const arrivals: number[] = [];
  let waits: { from: number; to: number }[] = [];
  let rateLimited = 0;
  let during = 0;
  return {
    arrived() {
      const at = now();
      arrivals.push(at);
      waits = waits.filter((wait) => wait.to > at);
      if (waits.some((wait) => at > wait.from + IN_FLIGHT_MS)) during++;
    },
    /** A 429 asking for `ms` was just answered. */
    asked(ms: number) {
      rateLimited++;
      const from = now();
      waits.push({ from, to: from + ms });
    },
    measure: (): Pace => ({
      requests: arrivals.length,
      maxPer1s: maxInWindow(arrivals, 1_000),
      maxPer10s: maxInWindow(arrivals, 10_000),
      rateLimitedAnswers: rateLimited,
      duringAskedWait: during,
    }),
  };
}
