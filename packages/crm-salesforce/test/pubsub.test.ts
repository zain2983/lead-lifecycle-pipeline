import { describe, expect, it } from "vitest";
import { ALL_CHANGES_TOPIC, type ReplayFrom, ReplayIdInvalidError } from "../src/pubsub.ts";
import { FakePubSubClient, fakeId } from "../src/testing/index.ts";

const change = () => ({ entity: "Opportunity", recordIds: [fakeId("006")] });

async function receive(bus: FakePubSubClient, from: ReplayFrom) {
  const ids: string[] = [];
  for await (const batch of bus.subscribe({ topic: ALL_CHANGES_TOPIC, from })) {
    ids.push(...batch.events.map((event) => Buffer.from(event.replayId).toString("hex")));
  }
  return ids;
}

describe("the fake event bus", () => {
  it("replays after a stored ID, and refuses one that has expired", async () => {
    const bus = new FakePubSubClient();
    const [first, second] = bus.publish(change(), change(), change());
    if (!first || !second) throw new Error("nothing published");
    const all = await receive(bus, { preset: "earliest" });
    expect(all).toHaveLength(3);
    expect(await receive(bus, { preset: "latest" })).toEqual([]);
    const after = { preset: "custom", replayId: second.replayId } as const;
    expect(await receive(bus, after)).toEqual(all.slice(2));
    bus.expire(1);
    await expect(receive(bus, { preset: "custom", replayId: first.replayId })).rejects.toThrow(
      ReplayIdInvalidError,
    );
  });
});
