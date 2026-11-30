import { approvalNotificationSchema, parseResumeEndpoint } from "@repo/agent-runtime";
import type { PendingProposal, RecordApprovalOutcome } from "@repo/agent-runtime/store";
import { logLine } from "@repo/core";
import { secretMatches } from "./secret.ts";

/**
 * `POST /api/sim/approvals`: the Human block's notification (PLAN Phase 5, step 5). It records the pending
 * proposal as an `Approval` row and does nothing else: it can't approve, and it can't write to the CRM.
 * Authenticated with a shared secret header. Logs IDs only, never the proposal.
 */

export const APPROVAL_SECRET_HEADER = "x-sim-approval-secret";
/** Far above what a proposal about a 4,000-character message needs. */
export const MAX_NOTIFICATION_BYTES = 128 * 1024;

export interface NotificationDeps {
  secret: string;
  record: (proposal: PendingProposal) => Promise<RecordApprovalOutcome>;
  log?: (event: Record<string, unknown>) => void;
}

const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status });

export async function handleApprovalNotification(
  request: Request,
  deps: NotificationDeps,
): Promise<Response> {
  const log = deps.log ?? ((event) => console.info(logLine(event)));
  const refuse = (status: number, error: string, extra: Record<string, unknown> = {}) => {
    log({ msg: "approval notification refused", status, error, ...extra });
    return reply(status, { error });
  };
  if (!secretMatches(request.headers.get(APPROVAL_SECRET_HEADER), deps.secret)) {
    return refuse(401, "unauthorized");
  }
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_NOTIFICATION_BYTES) return refuse(413, "too large");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return refuse(400, "not JSON");
  }
  const parsed = approvalNotificationSchema.safeParse(body);
  if (!parsed.success) {
    // Field paths only: the values quote the lead.
    const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)");
    return refuse(400, "not a triage proposal", { fields });
  }
  const { resumeEndpoint, contactId, proposal, checks, changes } = parsed.data;
  const target = parseResumeEndpoint(resumeEndpoint);
  if (!target) return refuse(400, "resumeEndpoint has an unexpected shape");
  const ids = { runId: target.runId };
  const recorded = await deps.record({
    workflowId: target.workflowId,
    proposalRunId: target.runId,
    contextId: target.contextId,
    diff: { contactId, proposal, checks, changes },
  });
  if (recorded.outcome === "unknown_run") return refuse(404, "unknown run", ids);
  if (recorded.outcome === "mismatch") return refuse(409, recorded.reason, ids);
  log({ msg: "approval notification", ...ids, ...recorded });
  return reply(200, { ...recorded });
}
