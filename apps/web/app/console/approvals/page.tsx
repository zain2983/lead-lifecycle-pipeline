import { type ApprovalDiff, approvalDiffSchema } from "@repo/agent-runtime";
import { loadEnv } from "@repo/core";
import type { Metadata } from "next";
import { requireAdmin } from "../../../lib/console/require-admin.ts";
import { webDb } from "../../../lib/db.ts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Approvals", robots: { index: false } };

const NOTICES: Record<string, string> = {
  decided: "Decision saved. The local worker resumes the run; until then nothing is written.",
  invalid: "That request wasn't complete.",
  wrong_passcode: "Wrong passcode. Nothing changed.",
  not_found: "No such approval.",
  already_decided: "409: this proposal was already decided. Nothing changed.",
};

const time = (value: Date | null) => value?.toISOString().replace(".000Z", "Z") ?? "—";

function Proposal({ diff }: { diff: ApprovalDiff }) {
  const { proposal, changes, checks } = diff;
  return (
    <>
      <p>
        <strong>{proposal.triage_disposition}</strong> · confidence {proposal.confidence} · route{" "}
        {proposal.route} · owner {proposal.owner}
      </p>
      <p>{proposal.rationale}</p>
      <table>
        <caption>Changes if approved</caption>
        <thead>
          <tr>
            <th>Property</th>
            <th>Now</th>
            <th>Proposed</th>
          </tr>
        </thead>
        <tbody>
          {changes.map((change) => (
            <tr key={change.property}>
              <td>
                <code>{change.property}</code>
              </td>
              <td>{change.current ?? "(empty)"}</td>
              <td>{change.proposed}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table>
        <caption>Evidence</caption>
        <thead>
          <tr>
            <th>Field</th>
            <th>Value</th>
            <th>Words from the lead</th>
          </tr>
        </thead>
        <tbody>
          {proposal.extracted.map((item) => (
            <tr key={`${item.field}:${item.value}:${item.evidence}`}>
              <td>{item.field}</td>
              <td>{item.value}</td>
              <td>
                <q>{item.evidence}</q>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {checks.length > 0 && (
        <p>
          Checks:{" "}
          {checks.map((check) => `${check.name} ${check.passed ? "passed" : "FAILED"}`).join(", ")}
        </p>
      )}
    </>
  );
}

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ result?: string }>;
}) {
  await requireAdmin();
  const { result } = await searchParams;
  const { prisma } = webDb(loadEnv(["database"]).DATABASE_URL);
  const include = {
    agentRun: { include: { lead: { select: { hubspotContactId: true } } } },
  } as const;
  const [pending, decided, runs] = await Promise.all([
    prisma.approval.findMany({
      where: { decision: null },
      orderBy: { createdAt: "asc" },
      take: 25,
      include,
    }),
    prisma.approval.findMany({
      where: { decision: { not: null } },
      orderBy: { decidedAt: "desc" },
      take: 20,
      include,
    }),
    prisma.agentRun.findMany({ orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  return (
    <main className="console">
      <h1>Approvals</h1>
      <p>
        Each proposal below paused a triage run. Nothing is written to the CRM unless a person
        approves it here. All data is synthetic.
      </p>
      {result && NOTICES[result] && <p role="status">{NOTICES[result]}</p>}

      <h2>Pending ({pending.length})</h2>
      {pending.length === 0 && <p>Nothing is waiting.</p>}
      {pending.map((approval) => {
        const diff = approvalDiffSchema.safeParse(approval.diff);
        return (
          <section key={approval.id}>
            <h3>Contact {approval.agentRun.lead.hubspotContactId?.toString() ?? "—"}</h3>
            <p>
              Run <code>{approval.agentRun.proposalRunId}</code> · workflow version{" "}
              {approval.agentRun.workflowVersion} · waiting since {time(approval.createdAt)}
            </p>
            {diff.success ? (
              <Proposal diff={diff.data} />
            ) : (
              <p>The proposal text isn't available.</p>
            )}
            <form method="post" action={`/api/console/approvals/${approval.id}`}>
              <label>
                Your name
                <input name="approver" maxLength={80} autoComplete="name" />
              </label>
              <label>
                Comment
                <input name="comment" maxLength={1000} />
              </label>
              <label>
                Admin passcode
                <input name="passcode" type="password" required autoComplete="current-password" />
              </label>
              <button type="submit" name="decision" value="approve">
                Approve
              </button>
              <button type="submit" name="decision" value="reject">
                Reject
              </button>
            </form>
          </section>
        );
      })}

      <h2>Decided</h2>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Contact</th>
              <th>Decision</th>
              <th>By</th>
              <th>Run result</th>
              <th>Proposal run ID</th>
              <th>Resume run ID</th>
            </tr>
          </thead>
          <tbody>
            {decided.map(({ agentRun, ...approval }) => (
              <tr key={approval.id}>
                <td>{agentRun.lead.hubspotContactId?.toString() ?? "—"}</td>
                <td>
                  {approval.decision} {time(approval.decidedAt)}
                </td>
                <td>{approval.approver}</td>
                <td>
                  {approval.resumedAt
                    ? ((agentRun.output as { outcome?: string } | null)?.outcome ?? agentRun.status)
                    : "waiting for the worker"}
                </td>
                <td>
                  <code>{agentRun.proposalRunId}</code>
                </td>
                <td>
                  <code>{agentRun.resumeRunId ?? "—"}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Recent runs</h2>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Started</th>
              <th>Version</th>
              <th>Status</th>
              <th>Outcome</th>
              <th>Disposition</th>
              <th>Proposal run ID</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.id}>
                <td>{time(run.createdAt)}</td>
                <td>{run.workflowVersion}</td>
                <td>{run.status}</td>
                <td>{(run.output as { outcome?: string } | null)?.outcome ?? "—"}</td>
                <td>{run.proposedDisposition ?? "—"}</td>
                <td>
                  <code>{run.proposalRunId}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
