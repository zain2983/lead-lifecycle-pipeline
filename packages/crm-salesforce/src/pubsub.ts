/**
 * What this pipeline needs from Salesforce's Pub/Sub API (gRPC, `eventbus.v1.PubSub/Subscribe`;
 * https://github.com/forcedotcom/pub-sub-api/blob/main/pubsub_api.proto, read 2026-12-01).
 *
 * No live client ships: the fake in `./testing` is the only implementation, and a real subscription is
 * untested. A real one must authenticate (`accesstoken`, `instanceurl`, `tenantid` metadata), fetch each
 * event's Avro schema (`GetSchema`), decode the payload, expand the header bitmaps to field names, keep
 * requesting events (`FetchRequest.num_requested`) and map the replay ID error codes to
 * `ReplayIdInvalidError`.
 */

/** Every selected object's changes, on the standard channel. */
export const ALL_CHANGES_TOPIC = "/data/ChangeEvents";

/** `ReplayPreset` and `replay_id` of the first `FetchRequest`. `custom` starts after that event. */
export type ReplayFrom =
  | { preset: "latest" }
  | { preset: "earliest" }
  | { preset: "custom"; replayId: Uint8Array };

export interface ReceivedChange {
  /** Opaque bytes. Stored and sent back, never computed with. */
  replayId: Uint8Array;
  /** The decoded payload, bitmaps already expanded (see `parseChangeEvent`). */
  payload: unknown;
}

export interface ChangeBatch {
  /** Empty for a keepalive. */
  events: ReceivedChange[];
  latestReplayId: Uint8Array;
}

export interface PubSubClient {
  /** Batches in replay order until the stream ends or fails. */
  subscribe(request: { topic: string; from: ReplayFrom }): AsyncIterable<ChangeBatch>;
}

/**
 * Salesforce refused the stored replay ID (`INVALID_ARGUMENT`, error code
 * `sfdc.platform.eventbus.grpc.subscription.fetch.replayid.corrupted`): outside the 72-hour window, or not
 * valid any more.
 */
export class ReplayIdInvalidError extends Error {
  override name = "ReplayIdInvalidError";
}
