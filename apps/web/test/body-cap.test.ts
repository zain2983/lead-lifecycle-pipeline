import { describe, expect, it } from "vitest";
import { readJson } from "../lib/capture/request.ts";

// The 32 kB cap of /api/collect and /api/lead is counted as the body arrives: a body that never ends is
// refused after a few chunks, not read to the end first.
describe("readJson", () => {
  it("stops reading a long body once it is over the cap", async () => {
    let pulled = 0;
    const chunk = new Uint8Array(1024).fill(32);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 10_000) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const request = new Request("http://localhost:3100/api/lead", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    const result = await readJson(request);
    expect(result).toEqual({ ok: false, status: 413, error: "body_too_large" });
    expect(pulled).toBeLessThan(100);
  });

  it("still reads a small JSON body", async () => {
    const request = new Request("http://localhost:3100/api/lead", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"a":1}',
    });
    expect(await readJson(request)).toEqual({ ok: true, body: { a: 1 } });
  });
});
