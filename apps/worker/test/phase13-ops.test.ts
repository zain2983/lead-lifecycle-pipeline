import { describe, expect, it } from "vitest";
import { dispatch } from "../src/ops/phase13.ts";
import { parseReconcileArgs, reconcileOptions } from "../src/ops/reconcile.ts";
import { parseTraceArgs } from "../src/ops/trace.ts";

describe("Phase 13 operator commands", () => {
  const now = new Date("2026-11-30T12:00:00Z");

  it("reconciles the 30 days ending yesterday by default", () => {
    const options = reconcileOptions(parseReconcileArgs([]), {}, now);
    expect(options).toMatchObject({ from: "2026-10-31", to: "2026-11-29", write: true });
  });

  it("takes one date, and treats the scheduled run's empty date as none", () => {
    const one = reconcileOptions(parseReconcileArgs(["--date", "2026-11-20"]), {}, now);
    expect(one).toMatchObject({ from: "2026-11-20", to: "2026-11-20" });
    expect(parseReconcileArgs(["--date", "", "--alert"])).toMatchObject({
      date: undefined,
      alert: true,
    });
  });

  it("refuses arguments it can't honour", () => {
    for (const argv of [
      ["--date", "2026-02-30"],
      ["--from", "2026-11-01"],
      ["--from", "2026-11-02", "--to", "2026-11-01"],
      ["--date", "2026-11-01", "--days", "3"],
      ["--tz", "Mars/Olympus"],
    ]) {
      expect(() => parseReconcileArgs(argv), argv.join(" ")).toThrow(/usage/);
    }
    expect(() => parseTraceArgs([])).toThrow(/--sample/);
    expect(parseTraceArgs(["--sample", "10", "--days", "7"])).toMatchObject({
      sample: 10,
      range: { days: 7 },
    });
  });

  it("answers 2 for bad arguments", async () => {
    expect(await dispatch(["reconcile", "--nope"])).toBe(2);
    expect(await dispatch(["trace"])).toBe(2);
  });
});
