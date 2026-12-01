import { describe, expect, it } from "vitest";
import { loadGate } from "../src/gate.ts";
import { readRecordings } from "../src/recordings.ts";
import { replay } from "../src/replay.ts";
import { compareSection, scoreRecording } from "../src/report.ts";
import { sourceHash } from "../src/source.ts";
import { recording } from "./recording.ts";

const config = { ...loadGate(), baseline: 1, runs: 1, known_blocked: [] as number[] };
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

  it("accepts an earlier dev recording without the cases added since", () => {
    const grown = recording(1, { split: "dev" });
    grown.recording.cases = grown.recording.cases.slice(0, -2);
    grown.recording.summary = scoreRecording(grown.recording).metrics;
    const result = replay(config, [base, grown, candidate], current);
    expect(result.passed, result.lines.join("\n")).toBe(true);
  });

  it("fails when the current source's dev recording misses a case, or a held-out recording does", () => {
    const short = recording(2, { split: "dev", hash: current });
    short.recording.cases = short.recording.cases.slice(0, -1);
    short.recording.summary = scoreRecording(short.recording).metrics;
    const result = replay(config, [base, candidate, short], current);
    expect(result.passed).toBe(false);
    expect(result.lines.join("\n")).toContain("recordings match the dataset");

    const held = structuredClone(base);
    held.recording.cases = held.recording.cases.slice(0, -1);
    expect(replay(config, [held, candidate], current).passed).toBe(false);
  });

  it("keeps the baseline's source passing after the dev set grows", () => {
    const grown = recording(1, { split: "dev", hash: current });
    grown.recording.cases = grown.recording.cases.slice(0, -2);
    grown.recording.summary = scoreRecording(grown.recording).metrics;
    const result = replay(config, [recording(1, { hash: current }), grown], current);
    expect(result.passed, result.lines.join("\n")).toBe(true);
  });

  it("compares two dev recordings on the cases both ran, and names the rest", () => {
    const older = recording(1, { split: "dev" }).recording;
    older.cases = older.cases.slice(0, -2);
    const newer = recording(2, { split: "dev" }).recording;
    const added = newer.cases.slice(-2).map((c) => c.key);
    const text = compareSection(older, newer);
    expect(text).toContain(`## dev split (${older.cases.length} cases)`);
    expect(text).toContain(`Left out, run by v2 only (2): ${added.join(", ")}.`);
  });

  // The check CI runs, on what is committed. It starts to apply once there is a recording.
  it.runIf(readRecordings().length > 0)("passes on this checkout", () => {
    const result = replay(loadGate(), readRecordings(), sourceHash());
    expect(result.passed, result.lines.join("\n")).toBe(true);
  });
});
