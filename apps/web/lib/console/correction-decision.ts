import { logLine } from "@repo/core";
import type { BatchDecision } from "@repo/corrections/review";
import { z } from "zod";
import { secretMatches } from "../sim/secret.ts";

/**
 * `POST /api/console/corrections/{id}`: approve or reject a correction batch from the console's form. The
 * passcode is asked in the form too, so a browser that remembers the page's Basic auth can't be made to
 * approve from another site. Writes only the decision.
 */
export interface CorrectionDecisionDeps {
  passcode: string;
  decide: (
    batchId: string,
    decision: { approved: boolean; approver: string; fingerprint: string },
  ) => Promise<BatchDecision>;
  log?: (event: Record<string, unknown>) => void;
}

const inputSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  passcode: z.string().min(1).max(200),
  approver: z.string().trim().min(1).max(80),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
});

export async function handleCorrectionDecision(
  request: Request,
  batchId: string,
  deps: CorrectionDecisionDeps,
): Promise<Response> {
  const log = deps.log ?? ((event) => console.info(logLine(event)));
  const answer = (result: BatchDecision | "invalid" | "wrong_passcode") => {
    log({ msg: "correction decision", batchId, result });
    return new Response(null, {
      status: 303,
      headers: { location: `/console/corrections?result=${result}` },
    });
  };
  let body: unknown;
  try {
    body = Object.fromEntries(await request.formData());
  } catch {
    return answer("invalid");
  }
  const parsed = inputSchema.safeParse(body);
  if (!parsed.success) return answer("invalid");
  const { decision, passcode, approver, fingerprint } = parsed.data;
  if (!secretMatches(passcode, deps.passcode)) return answer("wrong_passcode");
  if (!z.uuid().safeParse(batchId).success) return answer("not_found");
  return answer(
    await deps.decide(batchId, { approved: decision === "approve", approver, fingerprint }),
  );
}
