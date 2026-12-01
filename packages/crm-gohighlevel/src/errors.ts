import type { ErrorClass } from "@repo/core";

/**
 * A failed call to HighLevel, put in one error class (Phase 11.2). The message holds a status and a short
 * reason of ours, never an answer's body: that may quote a contact.
 */
export class GoHighLevelError extends Error {
  override name = "GoHighLevelError";
  constructor(
    message: string,
    readonly errorClass: ErrorClass,
    readonly status?: number,
    /** How long HighLevel asked to wait: the queue retries no sooner. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}
