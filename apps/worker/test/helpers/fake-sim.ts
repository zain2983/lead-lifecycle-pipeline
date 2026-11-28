import { createHash } from "node:crypto";
import { createSimClient, type TriageProposal } from "@repo/agent-runtime";
import type { PrismaClient } from "@repo/db";

/**
 * A Sim that behaves like v0.9.66 did in Spike B and Phase 5 for the calls the worker makes: a claimed
 * `X-Run-Id` answers `409 RUN_ID_CONFLICT`, a pause point resumes once and then answers `409` with no detail
 * code, and a resume gets a new run ID. It runs behind the real `SimClient`. It is a test double: nothing it
 * answers is evidence about Sim (`sim-live.test.ts` checks the real one).
 */

export const PROPOSAL: TriageProposal = {
  triage_disposition: "qualified",
  hs_lead_status: "OPEN",
  lifecyclestage: "marketingqualifiedlead",
  route: "sales",
  owner: "sales_queue",
  extracted: [{ field: "intent", value: "a demo", evidence: "We want a demo" }],
  rationale: "Asked for a demo.",
  confidence: 0.9,
};
export const CHANGES = [{ property: "triage_disposition", current: null, proposed: "qualified" }];

interface Run {
  status: "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
  version: number;
  input: Record<string, unknown>;
  output?: unknown;
}

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, message: string, code?: string) =>
  answer(status, {
    error: {
      code: status === 409 ? "CONFLICT" : "ERROR",
      message,
      ...(code && { details: { code } }),
    },
  });

export function fakeSim() {
  const runs = new Map<string, Run>();
  const requests: { method: string; path: string; body: unknown }[] = [];
  /** Resumes that reached a waiting pause point: each of these would write. */
  const resumes: { runId: string; input: Record<string, unknown> }[] = [];
  const hooks: {
    /** Runs after Sim has accepted a request, before the answer. Throw to lose the answer. */
    afterExecute?: (runId: string) => void | Promise<void>;
    afterResume?: () => void;
  } = {};

  const result = (run: Run, outcome: string) => ({
    data: {
      outcome,
      mode: "propose",
      contactId: run.input.contactId ?? "null",
      proposal: PROPOSAL,
      checks: [],
      changes: CHANGES,
    },
    status: 200,
  });

  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const headers = new Headers(init.headers);
    requests.push({ method: init.method ?? "GET", path, body });
    let match = /^\/api\/v2\/workflows\/[^/]+\/execute$/.exec(path);
    if (match) {
      const runId = headers.get("x-run-id") ?? "";
      if (runs.has(runId)) return refusal(409, "Run ID has already been used", "RUN_ID_CONFLICT");
      runs.set(runId, { status: "queued", version: body.run.version, input: body.input });
      await hooks.afterExecute?.(runId);
      return answer(202, { data: { runId, statusUrl: "x", executionTimeoutSeconds: null } });
    }
    match = /^\/api\/v2\/workflows\/([^/]+)\/runs\/([^/]+)\/resume$/.exec(path);
    if (match) {
      const runId = decodeURIComponent(match[2] ?? "");
      const run = runs.get(runId);
      if (run?.status !== "paused") return refusal(409, "Paused execution is not resumable");
      resumes.push({ runId, input: body.input });
      const resumeRunId = `resume-${resumes.length}-${runId.slice(-8)}`;
      const outcome = body.input.approved === true ? "written" : "rejected";
      run.status = "completed";
      run.output = result(run, outcome);
      runs.set(resumeRunId, { ...run });
      hooks.afterResume?.();
      return answer(202, { data: { runId: resumeRunId, statusUrl: "x" } });
    }
    match = /^\/api\/v2\/workflows\/([^/]+)\/runs\/([^/]+)$/.exec(path);
    if (match) {
      const runId = decodeURIComponent(match[2] ?? "");
      const run = runs.get(runId);
      if (!run) return refusal(404, "Run not found");
      const point = {
        contextId: "ctx-approval",
        blockId: "ctx-approval",
        blockName: "Approval",
        kind: "human",
        status: "paused",
        registeredAt: null,
        resumeAt: null,
        inputFields: null,
        queuePosition: null,
        display: {
          data: {
            responseStructure: [
              { name: "changes", type: "array", value: CHANGES },
              { name: "proposal", type: "object", value: PROPOSAL },
            ],
          },
        },
      };
      return answer(200, {
        data: {
          runId,
          workflowId: match[1],
          status: run.status,
          trigger: "api",
          startedAt: null,
          endedAt: null,
          durationMs: 1200,
          version: run.version,
          paused:
            run.status === "paused"
              ? {
                  contextId: null,
                  pausedAt: "2026-11-29T00:00:00Z",
                  pauseKind: "human",
                  blockedOnBlockId: null,
                  pausePointCount: 1,
                  resumedCount: 0,
                  points: [point],
                }
              : null,
          cost: { total: 0.001 },
          error: null,
          ...(run.output === undefined ? {} : { output: run.output }),
        },
      });
    }
    return refusal(404, `unexpected ${path}`);
  };

  return {
    client: createSimClient({ baseUrl: "http://sim.test", apiKey: "key", fetch }),
    runs,
    requests,
    resumes,
    hooks,
    set(runId: string, status: Run["status"]) {
      const run = runs.get(runId);
      if (!run) throw new Error(`no run ${runId}`);
      run.status = status;
    },
  };
}

/** A synthetic lead and its creation event, as intake and the triage job would leave them. */
export async function seedLead(prisma: PrismaClient, portalId: bigint, contactId: bigint) {
  const lead = await prisma.lead.create({
    data: {
      source: "hubspot_direct",
      email: `lead${contactId}@example.com`,
      message: "We want a demo",
      submittedAt: new Date("2026-11-28T10:00:00Z"),
      submittedTimeZone: "UTC",
      submittedAtLocal: "2026-11-28T10:00:00+00:00",
      hubspotPortalId: portalId,
      hubspotContactId: contactId,
    },
  });
  const hash = createHash("sha256").update(`phase5-test-${portalId}-${contactId}`).digest("hex");
  const key = `v1:${hash}`;
  const event = await prisma.crmEvent.create({
    data: {
      dedupeKey: key,
      portalId,
      subscriptionId: 1n,
      subscriptionType: "object.creation",
      objectTypeId: "0-1",
      objectId: contactId,
      eventId: contactId,
      occurredAt: new Date("2026-11-28T10:00:00Z"),
      attemptNumber: 0,
      rawPayload: {},
      leadId: lead.id,
    },
  });
  return { lead, event, key };
}

export async function cleanupPortal(prisma: PrismaClient, portalId: bigint) {
  const lead = { hubspotPortalId: portalId };
  await prisma.approval.deleteMany({ where: { agentRun: { lead } } });
  await prisma.agentRun.deleteMany({ where: { lead } });
  await prisma.crmEvent.deleteMany({ where: { portalId } });
  await prisma.lead.deleteMany({ where: lead });
}
