/**
 * HubSpot's burst limit, kept per account and per process: every client of one account shares one limiter, so
 * a new client for each job doesn't get a new, empty window.
 *
 * A request holds a slot from before it is sent until one window **after its answer** (or its failure). HubSpot
 * received it somewhere in between, so no window of that length can hold more than `maxRequests` arrivals,
 * whatever the network does to them. It costs one round trip of throughput per slot and window.
 *
 * Several processes each keep their own count: the account's budget has to be divided between them.
 */
export interface RateLimit {
  maxRequests: number;
  windowMs: number;
}

/** Half of the lowest documented burst limit (100 requests per 10 s). */
export const DEFAULT_RATE_LIMIT = { maxRequests: 50, windowMs: 10_000 } as const;

/** The longest a request waits out a block HubSpot announced. Longer ones go back to the queue. */
export const MAX_BLOCKED_WAIT_MS = 60_000;

/** Nothing was sent: HubSpot asked for a longer wait than a request should sit through. */
export class HubSpotRateLimitedError extends Error {
  override name = "HubSpotRateLimitedError";
  constructor(readonly retryAfterMs: number) {
    super(`HubSpot asked to wait ${Math.ceil(retryAfterMs / 1000)} s more: nothing was sent`);
  }
}

export interface AcquireOptions {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Give up waiting (the web form's inline upsert has a deadline). */
  signal?: AbortSignal;
  onWait?: (ms: number) => void;
}

export class HubSpotRateLimiter {
  /** When each answered request's slot frees up, oldest first. */
  readonly #cooling: number[] = [];
  #inFlight = 0;
  /** Set from HubSpot's `Retry-After`, or its headers saying the window is used up. */
  #blockedUntil = 0;
  /** Callers are served in the order they asked. */
  #queue: Promise<unknown> = Promise.resolve();
  #answered: (() => void) | undefined;

  constructor(public limit: RateLimit) {}

  /** Send nothing for this account before `until`. */
  block(until: number): void {
    this.#blockedUntil = Math.max(this.#blockedUntil, until);
  }

  /** Wait for a slot. Call the returned function once, when the request has been answered or has failed. */
  acquire(options: AcquireOptions): Promise<() => void> {
    const { signal } = options;
    const turn = this.#queue.then(() => this.#take(options));
    this.#queue = turn.catch(() => {});
    if (!signal) return turn;
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      if (signal.aborted) abort();
      signal.addEventListener("abort", abort, { once: true });
      turn.then(
        (release) => {
          signal.removeEventListener("abort", abort);
          // Granted after the caller gave up: nothing will be sent, so the slot is free at once.
          if (signal.aborted) this.#free();
          else resolve(release);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        },
      );
    });
  }

  async #take({ now, sleep, signal, onWait }: AcquireOptions): Promise<() => void> {
    for (;;) {
      signal?.throwIfAborted();
      const at = now();
      while (this.#cooling.length > 0 && (this.#cooling[0] as number) <= at) this.#cooling.shift();
      const blockedFor = this.#blockedUntil - at;
      if (blockedFor > MAX_BLOCKED_WAIT_MS) throw new HubSpotRateLimitedError(blockedFor);
      const full = this.#inFlight + this.#cooling.length >= this.limit.maxRequests;
      if (blockedFor <= 0 && !full) {
        this.#inFlight++;
        return this.#releaser(now);
      }
      const frees = this.#cooling[0];
      if (blockedFor <= 0 && frees === undefined) {
        // Every slot is a request still waiting for its answer.
        await new Promise<void>((resolve) => {
          this.#answered = resolve;
        });
        continue;
      }
      const wait = Math.max(blockedFor, full && frees !== undefined ? frees - at : 0, 1);
      onWait?.(wait);
      await sleep(wait);
    }
  }

  #releaser(now: () => number): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#cooling.push(now() + this.limit.windowMs);
      this.#free();
    };
  }

  /** One request fewer in flight: wake whoever waits for that. */
  #free(): void {
    this.#inFlight--;
    this.#answered?.();
    this.#answered = undefined;
  }
}

const limiters = new Map<string, HubSpotRateLimiter>();

/**
 * The process's limiter for one account on one API host. A budget given here replaces the limiter's; without
 * one, a new limiter gets `fallback`.
 */
export function sharedHubSpotLimiter(
  baseUrl: string,
  account: string,
  fallback: RateLimit,
  budget?: RateLimit,
): HubSpotRateLimiter {
  const key = `${new URL(baseUrl).origin}|${account}`;
  let limiter = limiters.get(key);
  if (!limiter) {
    limiter = new HubSpotRateLimiter(budget ?? fallback);
    limiters.set(key, limiter);
  } else if (budget) limiter.limit = budget;
  return limiter;
}
