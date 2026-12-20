import { loadEnv } from "@repo/core";
import type { Metadata } from "next";
import {
  Proposal,
  proposedLabel,
  SUBJECT_SELECT,
  subjectLabel,
} from "../../../lib/console/approvals-view.tsx";
import { ConsoleHeader } from "../../../lib/console/console-header.tsx";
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

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ result?: string }>;
}) {
  await requireAdmin();
  const { result } = await searchParams;
  const { prisma } = webDb(loadEnv(["database"]).DATABASE_URL);
  const include = { agentRun: { include: SUBJECT_SELECT } } as const;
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
    prisma.agentRun.findMany({
      orderBy: { createdAt: "desc" },
      take: 20,
      include: SUBJECT_SELECT,
    }),
  ]);
  return (
    <>
      <ConsoleHeader current="/console/approvals" />
      <main className="console">
        <h1>Approvals</h1>
        <p>
          Each proposal below paused a triage run, of a lead or of a support ticket. Nothing is
          written to the CRM or the helpdesk unless a person approves it. All data is synthetic.
        </p>
        {result && NOTICES[result] && <p role="status">{NOTICES[result]}</p>}

        <h2>Pending ({pending.length})</h2>
        {pending.length === 0 && <p>Nothing is waiting.</p>}
        {pending.map((approval) => (
          <section key={approval.id} className="approval">
            <div className="approval-head">
              <h3>{subjectLabel(approval.agentRun)}</h3>
              <span className="waiting">Waiting since {time(approval.createdAt)}</span>
            </div>
            <p className="meta">
              Run <code>{approval.agentRun.proposalRunId}</code> · workflow version{" "}
              {approval.agentRun.workflowVersion}
            </p>
            <Proposal subject={approval.agentRun.subjectType} diff={approval.diff} />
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
              <div className="decide">
                <button type="submit" name="decision" value="approve">
                  Approve
                </button>
                <button type="submit" name="decision" value="reject">
                  Reject
                </button>
              </div>
            </form>
          </section>
        ))}

        <h2>Decided</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Subject</th>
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
                  <td>{subjectLabel(agentRun)}</td>
                  <td>
                    {approval.decision} {time(approval.decidedAt)}
                  </td>
                  <td>{approval.approver}</td>
                  <td>
                    {!approval.resumedAt && agentRun.status === "paused"
                      ? "waiting for the worker"
                      : ((agentRun.output as { outcome?: string } | null)?.outcome ??
                        agentRun.status)}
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
                <th>Subject</th>
                <th>Version</th>
                <th>Status</th>
                <th>Outcome</th>
                <th>Proposed</th>
                <th>Proposal run ID</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id}>
                  <td>{time(run.createdAt)}</td>
                  <td>{subjectLabel(run)}</td>
                  <td>{run.workflowVersion}</td>
                  <td>{run.status}</td>
                  <td>{(run.output as { outcome?: string } | null)?.outcome ?? "—"}</td>
                  <td>{proposedLabel(run)}</td>
                  <td>
                    <code>{run.proposalRunId}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    </>
  );
}
