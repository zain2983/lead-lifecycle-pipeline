import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadGate } from "../src/gate.ts";
import { loadTicketSplit, TICKET_SPLIT_SIZES, TICKETS_DIR } from "../tickets/dataset.ts";
import { ticketSuite } from "../tickets/suite.ts";

/** The second held-out ticket split: offline checks only. No model, no Sim. */

const datasets = path.join(TICKETS_DIR, "datasets");
const read = (name: string) => readFileSync(path.join(datasets, name));

describe("ticket split test-2", () => {
  it("is frozen: the file matches its lock (a changed label means a new split, not an edit)", () => {
    const lock = read("test-2.lock").toString("utf8").trim();
    const actual = createHash("sha256").update(read("test-2.json")).digest("hex");
    expect(
      actual,
      "test-2.json changed without a matching test-2.lock; add a new split instead",
    ).toBe(lock);
  });

  it("loads: every case validates against the schema and the size is as declared", () => {
    const cases = loadTicketSplit("test-2");
    expect(cases).toHaveLength(TICKET_SPLIT_SIZES["test-2"]);
    for (const spec of cases) expect(spec.expected.note.length).toBeGreaterThan(0);
  });

  it("has ids that are unique and don't clash with dev or test", () => {
    const keys = (split: "dev" | "test" | "test-2") => loadTicketSplit(split).map((c) => c.key);
    const own = keys("test-2");
    expect(new Set(own).size).toBe(own.length);
    const others = new Set([...keys("dev"), ...keys("test")]);
    expect(own.filter((k) => others.has(k))).toEqual([]);
  });

  it("decides in the ticket gate, beside test", () => {
    const gate = loadGate(`${ticketSuite.root}/gate.yaml`);
    expect(gate.report_only_splits).toEqual([]);
    expect(gate.also_gated_splits).toEqual(["test-2"]);
    expect(gate.split).toBe("test");
  });
});
