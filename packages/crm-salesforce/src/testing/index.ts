import type { SalesforceEntity } from "../events.ts";
import {
  type ChangeBatch,
  type PubSubClient,
  type ReceivedChange,
  type ReplayFrom,
  ReplayIdInvalidError,
} from "../pubsub.ts";
import type { SalesforceRecordReader } from "../reread.ts";
import { changeEvent, type FixtureChange } from "./fixtures.ts";

export * from "./fixtures.ts";

/**
 * An in-memory event bus behind `PubSubClient`, with the replay behaviour the documentation describes:
 * `earliest` replays what is retained, `custom` starts after the given event, `latest` only what is already
 * there to come (nothing, here), and an ID it no longer holds is refused. The stream ends when the stored
 * events are delivered; a real one stays open. It imitates the documentation, not a live org.
 */
export class FakePubSubClient implements PubSubClient {
  readonly requests: { topic: string; from: ReplayFrom }[] = [];
  private events: ReceivedChange[] = [];
  private published = 0;

  constructor(private readonly batchSize = 2) {}

  /** Add events to the bus; each gets the next replay ID. */
  publish(...payloads: (FixtureChange | { raw: unknown })[]): ReceivedChange[] {
    const added = payloads.map((change) => {
      const replayId = new Uint8Array(8);
      new DataView(replayId.buffer).setBigUint64(0, BigInt(++this.published));
      return { replayId, payload: "raw" in change ? change.raw : changeEvent(change) };
    });
    this.events.push(...added);
    return added;
  }

  /** Drop the oldest events, as the retention window does. */
  expire(count: number): void {
    this.events.splice(0, count);
  }

  async *subscribe(request: { topic: string; from: ReplayFrom }): AsyncIterable<ChangeBatch> {
    this.requests.push(request);
    const { from } = request;
    let start = from.preset === "latest" ? this.events.length : 0;
    if (from.preset === "custom") {
      const wanted = Buffer.from(from.replayId);
      const at = this.events.findIndex((event) => wanted.equals(event.replayId));
      if (at < 0) throw new ReplayIdInvalidError("the replay ID is not in the retention window");
      start = at + 1;
    }
    for (let i = start; i < this.events.length; i += this.batchSize) {
      const events = this.events.slice(i, i + this.batchSize);
      yield { events, latestReplayId: (events.at(-1) as ReceivedChange).replayId };
    }
  }
}

/** Records by ID. An ID set to an `Error` throws it, as a timeout would; an unknown ID answers null. */
export class FakeRecordReader implements SalesforceRecordReader {
  readonly reads: { entity: SalesforceEntity; recordId: string }[] = [];
  constructor(readonly records = new Map<string, Record<string, unknown> | Error>()) {}

  async read(entity: SalesforceEntity, recordId: string): Promise<unknown> {
    this.reads.push({ entity, recordId });
    const record = this.records.get(recordId);
    if (record instanceof Error) throw record;
    return record ?? null;
  }
}
