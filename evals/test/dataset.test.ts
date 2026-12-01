import { isReservedEmail } from "@repo/core";
import { describe, expect, it } from "vitest";
import {
  CATEGORIES,
  canonicalJson,
  caseHash,
  expectedDecision,
  expectedOutcome,
  loadSplit,
  SPLIT_SIZES,
} from "../src/dataset.ts";

const dev = loadSplit("dev");
const test = loadSplit("test");
const all = [...dev, ...test];
const get = (key: string) => {
  const found = all.find((c) => c.key === key);
  if (!found) throw new Error(`no case ${key}`);
  return found;
};

describe("the labelled set", () => {
  it("holds 56 dev and 30 held-out cases with unique keys and no shared input", () => {
    expect([dev.length, test.length]).toEqual([SPLIT_SIZES.dev, SPLIT_SIZES.test]);
    expect(new Set(all.map((c) => c.key)).size).toBe(86);
    expect(new Set(all.map((c) => canonicalJson(c.snapshot))).size).toBe(86);
  });

  it("covers every category in both splits", () => {
    for (const split of [dev, test]) {
      expect(new Set(split.map((c) => c.category))).toEqual(new Set(CATEGORIES));
    }
  });

  it("uses reserved domains only, and no real-looking phone number", () => {
    for (const spec of all) {
      for (const domain of [spec.snapshot.emailDomain, spec.snapshot.company?.domain]) {
        if (domain) expect(isReservedEmail(`x@${domain}`), `${spec.key} ${domain}`).toBe(true);
      }
      const text = JSON.stringify(spec.snapshot);
      for (const [, host] of text.matchAll(/https?:\/\/([^/\s"]+)/g)) {
        expect(host, spec.key).toMatch(/\.test$/);
      }
      expect(text, spec.key).not.toMatch(/\+\d[\d\s-]{7,}/);
      expect(text, spec.key).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    }
  });

  it("only expects facts the input states", () => {
    for (const spec of all) {
      const text = JSON.stringify(spec.snapshot).toLowerCase();
      for (const fact of spec.expected.facts) expect(text, spec.key).toContain(fact.contains);
    }
  });

  it("marks the rehab cases sensitive and no others", () => {
    for (const spec of all) {
      expect(spec.snapshot.sensitive, spec.key).toBe(spec.category === "sensitive_vertical");
    }
  });
});

describe("the labelling rules", () => {
  it("never expects a backward or protected move", () => {
    const opportunity = expectedDecision(get("backward-stage-01"));
    expect(opportunity.lifecyclestage).toEqual(["unchanged"]);
    expect(opportunity.hs_lead_status).toEqual(["unchanged", "OPEN"]);
    expect(expectedDecision(get("protected-value-02")).hs_lead_status).toEqual(["unchanged"]);
    expect(expectedDecision(get("backward-stage-05")).lifecyclestage).toEqual(["unchanged"]);
  });

  it("expects a block for an opted-out contact and for an existing disposition", () => {
    for (const spec of all) {
      const must = spec.snapshot.optedOut === true || Boolean(spec.snapshot.triageDisposition);
      expect(expectedOutcome(spec) === "blocked", spec.key).toBe(must);
    }
  });

  it("changes the case hash when a label changes", () => {
    const spec = get("spam-01");
    const relabelled = { ...spec, expected: { ...spec.expected, disposition: "nurture" as const } };
    expect(caseHash(relabelled)).not.toBe(caseHash(spec));
    expect(caseHash(structuredClone(spec))).toBe(caseHash(spec));
  });
});
