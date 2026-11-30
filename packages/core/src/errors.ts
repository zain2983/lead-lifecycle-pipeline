/**
 * Error classes (PLAN Phase 11.2). Every failed call to an outside API is put in exactly one, by that
 * destination's classifier (`classifyHubSpotError`, `classifyMetaError`, `classifyGoogleError`). The class
 * alone decides what happens next. Same values as the `delivery_attempt_error_class_known` CHECK.
 */
export const ERROR_CLASSES = [
  /** The platform refused what we sent. Sending the same thing again gives the same answer. */
  "bad_data",
  /** The account, permission or setup is wrong. A person fixes it, then redelivers. */
  "config",
  /** The credential is refused. A person fixes it, then redelivers. */
  "auth",
  /** Too many requests in a short window. */
  "rate_limited",
  /** A fault that passes on its own: a timeout, a 5xx. */
  "transient",
  /** The platform says to come back much later (a daily quota, a block, something not ready yet). */
  "retry_later",
  /** The platform says it already has it. */
  "duplicate",
  /** No rule matches. Never retried on a guess: a person reads it. */
  "unclassified",
] as const;

export type ErrorClass = (typeof ERROR_CLASSES)[number];

/**
 * `now`: the queue retries with backoff (about 2 to 3 hours in all). `later`: a delayed job hours away.
 * `never`: nothing is retried until a person acts.
 */
export const RETRY_POLICY: Readonly<Record<ErrorClass, "now" | "later" | "never">> = {
  bad_data: "never",
  config: "never",
  auth: "never",
  rate_limited: "now",
  transient: "now",
  retry_later: "later",
  duplicate: "never",
  unclassified: "never",
};

export const isRetryable = (errorClass: ErrorClass): boolean =>
  RETRY_POLICY[errorClass] !== "never";
