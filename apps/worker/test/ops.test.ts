import { describe, expect, it, vi } from "vitest";
import { parseBackfillArgs } from "../src/ops/backfill.ts";
import { parseCorrectionsArgs } from "../src/ops/corrections.ts";
import { main } from "../src/ops/main.ts";
import { formatAge, parseQueuesArgs } from "../src/ops/queues.ts";
import { parseRedeliverArgs } from "../src/ops/redeliver.ts";
import { parseReplayArgs, parseSince } from "../src/ops/replay.ts";
import { blockedWarnings, parseSweepArgs } from "../src/ops/sweep.ts";

describe("ops sweep arguments", () => {
  it("requires --once and defaults the budget to 240 s", () => {
    expect(parseSweepArgs(["--once"])).toEqual({ budgetSeconds: 240 });
    expect(parseSweepArgs(["--once", "--budget", "30"])).toEqual({ budgetSeconds: 30 });
    expect(() => parseSweepArgs([])).toThrow(/--once/);
  });

  it("rejects a bad budget and unknown flags", () => {
    expect(() => parseSweepArgs(["--once", "--budget", "0"])).toThrow(/--budget/);
    expect(() => parseSweepArgs(["--once", "--budget", "1.5"])).toThrow(/--budget/);
    expect(() => parseSweepArgs(["--once", "--loop"])).toThrow();
    expect(() => parseSweepArgs(["--once", "extra"])).toThrow(/unexpected/);
  });
});

describe("ops replay arguments", () => {
  const now = new Date("2026-11-29T12:00:00Z");

  it("takes an ISO time with a zone, or an age", () => {
    expect(parseSince("2026-11-29T08:00:00Z")).toEqual(new Date("2026-11-29T08:00:00Z"));
    expect(parseSince("2026-11-29T13:00+05:00")).toEqual(new Date("2026-11-29T08:00:00Z"));
    expect(parseSince("30m", now)).toEqual(new Date("2026-11-29T11:30:00Z"));
    expect(parseSince("7d", now)).toEqual(new Date("2026-11-22T12:00:00Z"));
    for (const bad of ["yesterday", "2026-11-29", "2026-11-29T08:00:00", "5s"]) {
      expect(() => parseSince(bad)).toThrow(/--since/);
    }
  });

  it("needs a known source queue and --since", () => {
    expect(parseReplayArgs(["--queue", "triage", "--since", "1h", "--dry-run"])).toMatchObject({
      queue: "triage",
      dryRun: true,
    });
    expect(() => parseReplayArgs(["--queue", "triage-dlq", "--since", "1h"])).toThrow(/--queue/);
    expect(() => parseReplayArgs(["--queue", "triage"])).toThrow(/--since is required/);
    expect(() => parseReplayArgs(["--since", "1h"])).toThrow(/--queue/);
  });
});

describe("ops backfill and redeliver arguments", () => {
  it("are dry runs unless --apply, and need --since", () => {
    expect(parseBackfillArgs(["--since", "7d", "--portal", "123"])).toMatchObject({
      apply: false,
      portalId: 123n,
    });
    expect(() => parseBackfillArgs([])).toThrow(/--since is required/);
    expect(() => parseBackfillArgs(["--since", "1h", "--portal", "x"])).toThrow(/--portal/);
    const meta = ["--destination", "meta", "--since", "1h"];
    expect(parseRedeliverArgs(meta)).toMatchObject({ apply: false, states: ["rejected"] });
    expect(parseRedeliverArgs([...meta, "--include-unknown", "--apply"])).toMatchObject({
      apply: true,
      states: ["rejected", "unknown"],
    });
    expect(() => parseRedeliverArgs([...meta, "--class", "oops"])).toThrow(/--class/);
    expect(() => parseRedeliverArgs(["--since", "1h"])).toThrow(/--destination/);
  });
});

describe("ops corrections arguments", () => {
  const lead = "11111111-1111-1111-1111-111111111111";

  it("defaults to UTC, and needs evidence and a name for a stated disposition", () => {
    expect(parseCorrectionsArgs(["prepare"])).toMatchObject({ utcOffset: "+0000" });
    expect(() => parseCorrectionsArgs(["prepare", "--time-zone", "PST"])).toThrow(/offset/);
    expect(() => parseCorrectionsArgs(["prepare", "--lead", lead])).toThrow(/--evidence/);
    const stated = ["--lead", lead, "--disposition", "partial_refund", "--evidence", "note 7"];
    expect(
      parseCorrectionsArgs(["prepare", ...stated, "--confirmed-by", "me", "--total", "12.50"]),
    ).toMatchObject({ manual: { restatedTotal: 12.5, confirmedBy: "me" } });
  });

  it("takes Google's answer to an upload as a file or one row, never both", () => {
    const base = ["uploaded", "--batch", lead];
    expect(parseCorrectionsArgs(base)).toEqual({ command: "uploaded", batchId: lead });
    expect(
      parseCorrectionsArgs([...base, "--results", "r.csv", "--success-text", "ok"]),
    ).toMatchObject({ results: { successText: "ok" } });
    const row = ["--event", lead, "--status", "applied"];
    expect(() => parseCorrectionsArgs([...base, ...row])).toThrow(/--note/);
    expect(parseCorrectionsArgs([...base, ...row, "--note", "seen"])).toMatchObject({
      row: { status: "applied" },
    });
    expect(() => parseCorrectionsArgs([...base, "--results", "r.csv", ...row])).toThrow(/not both/);
    expect(() => parseCorrectionsArgs([...base, "--success-text", "ok"])).toThrow(/--results/);
  });

  it("needs a name and what was seen to approve", () => {
    expect(() => parseCorrectionsArgs(["approve", "--batch", lead])).toThrow(/--by/);
    expect(
      parseCorrectionsArgs(["approve", "--batch", lead, "--by", "me", "--fingerprint", "ab"]),
    ).toMatchObject({ approved: true });
    expect(() => parseCorrectionsArgs(["submit"])).toThrow(/--batch/);
    expect(() => parseCorrectionsArgs(["delete"])).toThrow(/unknown/);
  });
});

describe("ops output and exit codes", () => {
  it("formats ages", () => {
    expect([null, 5, 65, 3_700, 200_000].map(formatAge)).toEqual([
      "-",
      "5s",
      "1m5s",
      "1h1m",
      "2d7h",
    ]);
    expect(parseQueuesArgs(["--json"])).toEqual({ json: true });
  });

  it("warns only about contacts held longer than one sweep interval", () => {
    const held = { queue: "conversion-meta", key: "1:2", jobId: "abc" };
    expect(blockedWarnings([{ ...held, blockedSeconds: 30 }])).toEqual([]);
    expect(blockedWarnings([{ ...held, blockedSeconds: 601 }])).toEqual([
      expect.stringContaining("::warning title=Blocked contact::conversion-meta: contact 1:2"),
    ]);
  });

  it("answers 2 for an unknown command or bad arguments, without connecting", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["nope"])).toBe(2);
    expect(await main(["replay", "--queue", "triage"])).toBe(2);
    expect(await main(["queues", "--loud"])).toBe(2);
    error.mockRestore();
  });
});
