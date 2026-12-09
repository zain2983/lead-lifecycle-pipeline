import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  GAP_THRESHOLDS,
  heartbeatPing,
  queueAlerts,
  type Report,
  reconciliationAlerts,
  sendSlack,
  sentryCheckIn,
} from "../src/index.ts";

/** A local stand-in for the three services. Untested against the real ones. */
const seen: { method: string; url: string; body: string }[] = [];
let answer: number | "hang" = 200;
let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    seen.push({
      method: req.method ?? "",
      url: req.url ?? "",
      body: Buffer.concat(chunks).toString("utf8"),
    });
    if (answer !== "hang") res.writeHead(answer).end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(() => {
  seen.length = 0;
  answer = 200;
});

function report(lost: number, passed: number, unexplained = 0): Report {
  const row = (bucket: "passed" | "excluded_by_policy", reason: string, count: number) => ({
    hop: "conversion_events" as const,
    clickDate: "2026-11-29",
    action: "lead",
    destination: "google" as const,
    bucket,
    reason,
    ruleVersion: reason ? "routing-1" : null,
    count,
    immature: false,
  });
  return {
    from: "2026-11-29",
    to: "2026-11-29",
    rows: [row("passed", "", passed), row("excluded_by_policy", "no_click_id", lost)],
    unexplained: Array.from({ length: unexplained }, (_, i) => ({
      hop: "leads",
      clickDate: "2026-11-29",
      destination: "all",
      recordId: String(i),
      why: "no recorded reason",
    })),
    unexplainedGap: unexplained,
  } as unknown as Report;
}

const one = [{ key: "k", title: "a <title>", detail: "d", todo: "t" }];

describe("what raises an alert", () => {
  it("fires a gap reason only above both its count and its share", () => {
    expect(reconciliationAlerts(report(4, 0))).toEqual([]);
    expect(reconciliationAlerts(report(6, 20))).toEqual([]);
    expect(reconciliationAlerts(report(9, 1))).toMatchObject([
      { key: "gap:no_click_id:google", title: expect.stringContaining("9 of 10 (90%)") },
    ]);
  });

  it("never fires on click IDs that consent kept us from storing", () => {
    const refused = report(9, 1);
    for (const row of refused.rows) if (row.reason) row.reason = "click_ids_not_kept";
    expect(reconciliationAlerts(refused)).toEqual([]);
    expect(GAP_THRESHOLDS.map((t) => t.reason)).not.toContain("click_ids_not_kept");
  });

  it("always fires an unexplained record", () => {
    expect(reconciliationAlerts(report(0, 5, 1)).map((a) => a.key)).toEqual(["unexplained_gap"]);
  });

  it("fires a dead-letter queue that grew, and a contact held too long", () => {
    const queue = { queue: "conversion-meta", deadLetterSize: 3, blocked: 1, blockedSeconds: 700 };
    expect(queueAlerts([queue], { "conversion-meta": 1 }).map((a) => a.key)).toEqual([
      "dlq_growth:conversion-meta",
      "blocked:conversion-meta",
    ]);
    expect(queueAlerts([{ ...queue, blockedSeconds: 60 }], { "conversion-meta": 3 })).toEqual([]);
  });
});

describe("the outside calls, against a fake", () => {
  it("does nothing when no URL is set", async () => {
    expect(await sendSlack(undefined, one, "x")).toEqual({ outcome: "off" });
    expect(await sentryCheckIn(undefined, "ok")).toEqual({ outcome: "off" });
    expect(await heartbeatPing(undefined, true)).toEqual({ outcome: "off" });
    expect(seen).toEqual([]);
  });

  it("posts one Slack message, escaped, and nothing when there is no alert", async () => {
    expect(await sendSlack(`${base}/slack`, [], "x")).toEqual({ outcome: "off" });
    expect(await sendSlack(`${base}/slack`, one, "run")).toEqual({ outcome: "sent", status: 200 });
    expect(seen).toHaveLength(1);
    expect(JSON.parse(seen[0]?.body ?? "{}").text).toContain("a &lt;title&gt;");
  });

  it("reports a refusal and a silence as they are", async () => {
    answer = 500;
    expect(await sendSlack(`${base}/slack`, one, "x")).toEqual({ outcome: "failed", status: 500 });
    answer = "hang";
    expect(await sendSlack(`${base}/slack`, one, "x", 100)).toEqual({ outcome: "unknown" });
  });

  it("checks in to the cron monitor and pings the heartbeat", async () => {
    await sentryCheckIn(`${base}/cron/reconcile/key/`, "in_progress");
    await sentryCheckIn(`${base}/cron/reconcile/key/`, "ok");
    await heartbeatPing(`${base}/heartbeat/abc`, true);
    await heartbeatPing(`${base}/heartbeat/abc`, false);
    expect(seen.map((s) => s.url)).toEqual([
      "/cron/reconcile/key/?status=in_progress",
      "/cron/reconcile/key/?status=ok",
      "/heartbeat/abc",
      "/heartbeat/abc/fail",
    ]);
  });
});
