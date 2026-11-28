import { describe, expect, it } from "vitest";
import {
  parseResumeEndpoint,
  triageProposalSchema,
  triageRunId,
  triageRunResultSchema,
  triageSnapshotSchema,
} from "../src/index.ts";

describe("triageRunId", () => {
  it("is the same for the same event and version, and differs for another of either", () => {
    const id = triageRunId("v1:abc", 1);
    expect(id).toMatch(/^triage_[0-9a-f]{64}$/);
    expect(triageRunId("v1:abc", 1)).toBe(id);
    expect(triageRunId("v1:abc", 2)).not.toBe(id);
    expect(triageRunId("v1:abd", 1)).not.toBe(id);
    expect(() => triageRunId("", 1)).toThrow(TypeError);
    expect(() => triageRunId("v1:abc", 0)).toThrow(TypeError);
  });
});

describe("parseResumeEndpoint", () => {
  it("reads the run and the pause point from the URL Sim sends", () => {
    expect(parseResumeEndpoint("http://localhost:3000/api/resume/wf-1/triage_ab/ctx-9")).toEqual({
      workflowId: "wf-1",
      runId: "triage_ab",
      contextId: "ctx-9",
    });
  });
  it("refuses another shape", () => {
    expect(parseResumeEndpoint("http://localhost:3000/resume/wf-1/run-1")).toBeNull();
    expect(parseResumeEndpoint("<approval.resumeEndpoint>")).toBeNull();
    expect(parseResumeEndpoint("http://x/api/resume/a/%E0%A4%A/c")).toBeNull();
  });
});

describe("schemas", () => {
  it('reads the "null" contact ID Sim writes for a snapshot run', () => {
    const result = triageRunResultSchema.parse({
      outcome: "blocked",
      mode: "shadow",
      contactId: "null",
      proposal: null,
      checks: [],
      changes: [],
    });
    expect(result.contactId).toBeNull();
  });
  it("refuses a proposal with an extra property", () => {
    expect(triageProposalSchema.safeParse({ triage_disposition: "qualified" }).success).toBe(false);
  });
  it("refuses personal fields in a snapshot", () => {
    expect(triageSnapshotSchema.safeParse({ email: "a@example.com" }).success).toBe(false);
  });
});
