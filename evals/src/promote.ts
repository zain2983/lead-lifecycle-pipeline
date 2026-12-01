import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  approvalDiffSchema,
  type LogDetail,
  type SimClient,
  type TriageSnapshot,
  triageSnapshotSchema,
} from "@repo/agent-runtime";
import { isReservedEmail } from "@repo/core";
import type { Prisma, PrismaClient } from "@repo/db";
import { z } from "zod";
import { canonicalJson, EVALS_DIR, sha256 } from "./dataset.ts";
import { redactText } from "./trace.ts";

/**
 * A rejected approval becomes a candidate eval case (PLAN 6.6). The snapshot is what the model actually saw:
 * the Context block's output in the proposal run's log. A person labels the candidate and moves it into
 * `dev.json` before the next deploy; nothing here scores it.
 */

export const CANDIDATES_FILE = path.join(EVALS_DIR, "datasets", "candidates.json");

const candidateSchema = z.strictObject({
  key: z.string(),
  origin: z.string(),
  snapshot: triageSnapshotSchema,
  /** What was rejected, for whoever labels it. */
  rejected: z.strictObject({
    disposition: z.string(),
    confidence: z.number(),
    rationale: z.string(),
    comment: z.string().nullable(),
  }),
  /** Filled in by the reviewer. */
  expected: z.null(),
});
export type Candidate = z.infer<typeof candidateSchema>;

export function readCandidates(file = CANDIDATES_FILE): Candidate[] {
  if (!existsSync(file)) return [];
  return z.array(candidateSchema).parse(JSON.parse(readFileSync(file, "utf8")));
}

interface Span {
  name: string;
  output?: unknown;
  children?: Span[];
}

const find = (spans: Span[], name: string): Span | undefined => {
  for (const span of spans) {
    const found = span.name === name ? span : find(span.children ?? [], name);
    if (found) return found;
  }
};

const record = z.record(z.string(), z.unknown());
const contextSchema = z.looseObject({
  lead: record,
  current: record,
  optedOut: z.boolean(),
  sensitive: z.boolean(),
});

const clean = (value: unknown): unknown => {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(clean);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .map(([k, v]) => [k, clean(v)])
      .filter(([, v]) => v !== null && !(Array.isArray(v) && v.length === 0)),
  );
};

/** Rebuilds the snapshot from the Context block's output. Refuses a lead outside the reserved domains. */
export function snapshotFromLog(log: LogDetail): TriageSnapshot {
  const span = find(log.traceSpans as unknown as Span[], "Context");
  const context = contextSchema.parse((span?.output as { result?: unknown } | undefined)?.result);
  const { lead, current } = context;
  const domain = lead.emailDomain;
  if (typeof domain === "string" && !isReservedEmail(`x@${domain}`)) {
    throw new Error(
      "the lead's email domain isn't reserved: only synthetic data may become a case",
    );
  }
  return triageSnapshotSchema.parse(
    clean({
      ...lead,
      lifecycleStage: current.lifecyclestage,
      leadStatus: current.hs_lead_status,
      triageDisposition: current.triage_disposition,
      optedOut: context.optedOut,
      sensitive: context.sensitive,
    }),
  );
}

export interface PromoteDeps {
  prisma: PrismaClient;
  sim: Pick<SimClient, "getLog">;
  file?: string;
}

export async function promote(
  deps: PromoteDeps,
  approvalId: string,
): Promise<{ candidate: Candidate; added: boolean }> {
  const approval = await deps.prisma.approval.findUniqueOrThrow({
    where: { id: approvalId },
    include: { agentRun: { include: { lead: { select: { piiPurgedAt: true } } } } },
  });
  if (approval.decision !== "rejected") {
    throw new Error(`approval ${approvalId} is ${approval.decision ?? "pending"}, not rejected`);
  }
  // Sim still holds the log of a lead that asked to be deleted. It must not come back as a test case.
  const { lead } = approval.agentRun;
  // A ticket's approval has no lead: its cases are labelled by hand (evals/tickets).
  if (!lead) throw new Error("promote reads lead approvals only");
  if (lead.piiPurgedAt) throw new Error("the lead's data was purged");
  const diff = approvalDiffSchema.parse(approval.diff);
  const snapshot = snapshotFromLog(await deps.sim.getLog(approval.agentRun.proposalRunId));

  const file = deps.file ?? CANDIDATES_FILE;
  const all = readCandidates(file);
  const key = `candidate-${approvalId.slice(0, 8)}`;
  const candidate: Candidate = {
    key,
    origin: `approval:${approvalId}`,
    snapshot,
    rejected: {
      disposition: diff.proposal.triage_disposition,
      confidence: diff.proposal.confidence,
      rationale: redactText(diff.proposal.rationale),
      comment: approval.comment === null ? null : redactText(approval.comment),
    },
    expected: null,
  };
  const added = !all.some((c) => c.key === key);
  if (added) {
    writeFileSync(file, `${JSON.stringify([...all, candidate], null, 2)}\n`);
  }
  const data = {
    split: "dev" as const,
    category: "candidate",
    snapshot: snapshot as Prisma.InputJsonValue,
    expected: {},
    contentHash: sha256(canonicalJson(snapshot)),
    promotedFromApprovalId: approvalId,
  };
  await deps.prisma.evalCase.upsert({ where: { key }, create: { key, ...data }, update: {} });
  return { candidate, added };
}
