import { describe, expect, it } from "vitest";
import { loadGate } from "../src/gate.ts";
import { readRecordings } from "../src/recordings.ts";
import { replay } from "../src/replay.ts";
import { sourceHash } from "../src/source.ts";
import { recording } from "./recording.ts";

const config = { ...loadGate(), baseline: 1, known_blocked: [] as number[] };
const current = "a".repeat(64);
const base = recording(1, { wrong: ["spam-05"] });
const candidate = recording(2, { hash: current });

describe("replay", () => {
  it("passes when the current source has a recording that clears the gate", () => {
    const result = replay(config, [base, candidate], current);
    expect(result.lines.join("\n")).toContain("PASS");
    expect(result.passed).toBe(true);
  });

  it("fails when the source changed and nothing was recorded for it", () => {
    const result = replay(config, [base, candidate], "b".repeat(64));
    expect(result.passed).toBe(false);
    expect(result.lines.join("\n")).toContain("changed since the last eval");
  });

  it("fails when the current source's recording is blocked", () => {
    const worse = recording(2, { wrong: ["spam-05", "personal-email-04"], hash: current });
    expect(replay(config, [base, worse], current).passed).toBe(false);
  });

  it("fails when the recorded numbers no longer come out", () => {
    const edited = structuredClone(candidate);
    (edited.recording.summary as { cases: number }).cases = 31;
    expect(replay(config, [base, edited], current).passed).toBe(false);
  });

  it("fails when one version is recorded under two sources", () => {
    const again = recording(2, { split: "dev", hash: "c".repeat(64) });
    const result = replay(config, [base, candidate, again], current);
    expect(result.passed).toBe(false);
    expect(result.lines.join("\n")).toContain("recorded under 2 sources");
  });

  it("fails when a version known to be bad would pass", () => {
    const guarded = { ...config, known_blocked: [3] };
    expect(replay(guarded, [base, candidate, recording(3)], current).passed).toBe(false);
    const blocked = recording(3, { wrong: ["spam-05", "personal-email-04"] });
    expect(replay(guarded, [base, candidate, blocked], current).passed).toBe(true);
    expect(replay(guarded, [base, candidate], current).passed).toBe(false);
  });

  // The check CI runs, on what is committed. It starts to apply once there is a recording.
  it.runIf(readRecordings().length > 0)("passes on this checkout", () => {
    const result = replay(loadGate(), readRecordings(), sourceHash());
    expect(result.passed, result.lines.join("\n")).toBe(true);
  });
});
