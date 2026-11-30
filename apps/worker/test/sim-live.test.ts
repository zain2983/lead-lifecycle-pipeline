import { randomUUID } from "node:crypto";
import {
  createSimClient,
  type RunStatus,
  SimApiError,
  type SimClient,
  triageRunId,
  triageRunResultSchema,
} from "@repo/agent-runtime";
import { loadEnv } from "@repo/core";
import { beforeAll, describe, expect, it } from "vitest";

// The three retry-safety checks of PLAN Phase 5, step 6, against the real Sim and the deployed lead-triage
// version. Skipped unless SIM_LIVE_TESTS=1 (CI has no Sim). Each run of this file makes ONE real LLM call.
// The input is a synthetic snapshot, so the approved path ends at `approved_no_target`: no HubSpot record can
// be written. docs/evidence/phase-5 checks the "one write" half on a demo contact.
const live = process.env.SIM_LIVE_TESTS === "1";

const input = {
  mode: "propose",
  snapshot: {
    emailDomain: "saltmarsh.example.com",
    jobTitle: "Head of Finance",
    companyName: "Saltmarsh Robotics",
    message: "We want a demo this month and a quote for 300 seats. The budget is approved.",
    city: "Rotterdam",
    country: "Netherlands",
    lifecycleStage: "lead",
    sensitive: false,
  },
};

const log = (event: Record<string, unknown>) => console.info(JSON.stringify(event));

describe.skipIf(!live)("retry safety on the real Sim", () => {
  let sim: SimClient;
  let workflowId: string;
  let version: number;
  const eventKey = `v1:live-test-${randomUUID()}`;
  let runId: string;
  let contextId: string;

  const until = async (id: string, done: (run: RunStatus) => boolean) => {
    for (let i = 0; i < 90; i++) {
      try {
        const run = await sim.getRun(workflowId, id, { includeOutput: true });
        if (done(run)) return run;
        if (run.status === "failed") throw new Error(`run failed: ${run.error?.message}`);
      } catch (error) {
        if (!(error instanceof SimApiError && error.status === 404)) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`run ${id} didn't get there`);
  };
  const refusal = async (call: Promise<unknown>) => {
    const error = await call.then(
      () => null,
      (e: unknown) => e,
    );
    if (!(error instanceof SimApiError)) throw new Error("expected Sim to refuse");
    log({ msg: "refused", status: error.status, code: error.detailCode, message: error.message });
    return error;
  };
  const execute = () => sim.execute(workflowId, { runId, version, input });

  beforeAll(() => {
    const env = loadEnv(["sim", "simTriage"]);
    sim = createSimClient({ baseUrl: env.SIM_BASE_URL, apiKey: env.SIM_API_KEY });
    workflowId = env.SIM_TRIAGE_WORKFLOW_ID;
    version = env.SIM_TRIAGE_WORKFLOW_VERSION;
    runId = triageRunId(eventKey, version);
  });

  it("queue retry: the same X-Run-Id is 409 RUN_ID_CONFLICT and starts no second run", async () => {
    const first = await execute();
    expect([first.httpStatus, first.runId]).toEqual([202, runId]);
    log({ msg: "started", runId, version });
    const error = await refusal(execute());
    expect(error.status).toBe(409);
    expect(error.isRunIdConflict).toBe(true);
    const paused = await until(runId, (run) => run.status === "paused");
    expect(paused.version).toBe(version);
    contextId = paused.paused?.points[0]?.contextId ?? "";
    expect(contextId).not.toBe("");
  }, 120_000);

  it("double approve: the second resume is 409 and nothing runs twice", async () => {
    const approve = () =>
      sim.resume(workflowId, runId, { contextId, input: { approved: true, comment: "live test" } });
    const first = await approve();
    log({ msg: "resumed", httpStatus: first.httpStatus, resumeRunId: first.runId });
    expect((await refusal(approve())).status).toBe(409);
    const done = await until(first.runId, (run) => run.status === "completed");
    const body = (done.output as { data?: unknown }).data ?? done.output;
    expect(triageRunResultSchema.parse(body).outcome).toBe("approved_no_target");
    expect((await refusal(approve())).status).toBe(409);
  }, 120_000);

  it("replay of the same event and version: 409, no new run, so no write", async () => {
    const before = await until(runId, (run) => run.status === "completed");
    const error = await refusal(execute());
    expect([error.status, error.isRunIdConflict]).toEqual([409, true]);
    const after = await sim.getRun(workflowId, runId);
    expect([after.status, after.endedAt]).toEqual(["completed", before.endedAt]);
  }, 120_000);
});
