import type { Prisma, PrismaClient } from "@repo/db";
import { caseHash } from "./dataset.ts";
import { type CaseRun, caseRunSchema } from "./record.ts";
import type { CaseLike, MetricsLike, ScoreLike, Split } from "./suite.ts";

/** `EvalCase`, `EvalRun` and `EvalResult`: the database copy of what the harness ran. */

const json = (value: unknown) => value as Prisma.InputJsonValue;

/** The enum value Prisma knows a split by: `test-2` is stored as `test-2` (`@map`), named `test_2` in the client. */
export const dbSplit = (split: Split): "dev" | "test" | "test_2" =>
  split === "test-2" ? "test_2" : split;

export interface RunHeader {
  workflowId: string;
  workflowVersion: number;
  split: Split;
  model: string;
  sourceHash: string;
}

export function createEvalStore(prisma: PrismaClient) {
  return {
    async upsertCases(specs: CaseLike[], split: Split): Promise<Map<string, string>> {
      const ids = new Map<string, string>();
      for (const spec of specs) {
        const data = {
          split: dbSplit(split),
          category: spec.category,
          snapshot: json(spec.snapshot),
          expected: json(spec.expected),
          contentHash: caseHash(spec),
        };
        const row = await prisma.evalCase.upsert({
          where: { key: spec.key },
          create: { key: spec.key, ...data },
          update: data,
        });
        ids.set(spec.key, row.id);
      }
      return ids;
    },

    async createRun(header: RunHeader) {
      return prisma.evalRun.create({ data: { ...header, split: dbSplit(header.split) } });
    },

    /** An earlier run to carry on, with the cases it already has. */
    async openRun(evalRunId: string) {
      const run = await prisma.evalRun.findUniqueOrThrow({
        where: { id: evalRunId },
        include: { results: true },
      });
      return { run, done: run.results.map((r) => caseRunSchema.parse(r.output)) };
    },

    async saveResult(evalRunId: string, evalCaseId: string, run: CaseRun, scores: ScoreLike) {
      const data = {
        simRunId: run.simRunId,
        status: run.status,
        output: json(run),
        scores: json(scores),
        latencyMs: run.durationMs === null ? null : Math.round(run.durationMs),
        costUsd: run.costUsd,
      };
      await prisma.evalResult.upsert({
        where: { evalRunId_evalCaseId: { evalRunId, evalCaseId } },
        create: { evalRunId, evalCaseId, ...data },
        update: data,
      });
    },

    async finishRun(
      evalRunId: string,
      outcome: { status: "completed" | "failed"; summary?: MetricsLike; reportPath?: string },
    ) {
      await prisma.evalRun.update({
        where: { id: evalRunId },
        data: {
          status: outcome.status,
          completedAt: new Date(),
          ...(outcome.summary && { summary: json(outcome.summary) }),
          ...(outcome.reportPath && { reportPath: outcome.reportPath }),
        },
      });
    },
  };
}
