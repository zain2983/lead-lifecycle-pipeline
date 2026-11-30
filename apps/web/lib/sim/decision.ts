import type { DecideOutcome } from "@repo/agent-runtime/store";
import { logLine } from "@repo/core";
import { z } from "zod";
import { secretMatches } from "./secret.ts";

/**
 * Approve or Reject (PLAN Phase 5, step 5): `POST /api/console/approvals/{id}`, as JSON or as the console
 * page's form. Behind the admin passcode, and it only writes the decision on the `Approval` row; the local
 * worker resumes Sim. The first decision wins: a second one is `409`.
 */

export interface DecisionDeps {
  passcode: string;
  decide: (
    approvalId: string,
    decision: { approved: boolean; approver: string; comment?: string },
  ) => Promise<DecideOutcome>;
  log?: (event: Record<string, unknown>) => void;
}

const inputSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  passcode: z.string().min(1).max(200),
  approver: z.string().trim().max(80).optional(),
  comment: z.string().trim().max(1000).optional(),
});

const APPROVALS_PAGE = "/console/approvals";
const STATUS = {
  decided: 200,
  invalid: 400,
  wrong_passcode: 401,
  not_found: 404,
  already_decided: 409,
} as const;
export type DecisionResult = keyof typeof STATUS;

export async function handleDecision(
  request: Request,
  approvalId: string,
  deps: DecisionDeps,
): Promise<Response> {
  const log = deps.log ?? ((event) => console.info(logLine(event)));
  const isForm = !(request.headers.get("content-type") ?? "").includes("application/json");
  const answer = (result: DecisionResult) => {
    log({ msg: "approval decision", approvalId, result });
    // A browser form goes back to the page, which says what happened; a client gets the status.
    return isForm
      ? new Response(null, {
          status: 303,
          headers: { location: `${APPROVALS_PAGE}?result=${result}` },
        })
      : Response.json({ result }, { status: STATUS[result] });
  };
  let body: unknown;
  try {
    body = isForm ? Object.fromEntries(await request.formData()) : await request.json();
  } catch {
    return answer("invalid");
  }
  const parsed = inputSchema.safeParse(body);
  if (!parsed.success) return answer("invalid");
  const { decision, passcode, approver, comment } = parsed.data;
  if (!secretMatches(passcode, deps.passcode)) return answer("wrong_passcode");
  if (!z.uuid().safeParse(approvalId).success) return answer("not_found");
  return answer(
    await deps.decide(approvalId, {
      approved: decision === "approve",
      approver: approver || "console admin",
      comment,
    }),
  );
}
