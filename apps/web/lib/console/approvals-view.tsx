import {
  type ApprovalDiff,
  approvalDiffSchema,
  type TicketApprovalDiff,
  ticketApprovalDiffSchema,
  ticketRunResultSchema,
} from "@repo/agent-runtime";
import type { Prisma } from "@repo/db";

/**
 * How the console shows an agent run and its approval, for each subject (ADR 0019). A subject is named by its
 * type and its ID in the other system, never by a name or address. A ticket's proposal is shown by its closed
 * values only: the reply, rationale and quotes are free text from or about the ticket.
 */

/** What the pages read to name a run's subject. */
export const SUBJECT_SELECT = {
  lead: { select: { hubspotContactId: true } },
  ticket: { select: { ref: true } },
} satisfies Prisma.AgentRunInclude;

type SubjectRun = Prisma.AgentRunGetPayload<{ include: typeof SUBJECT_SELECT }>;

export function subjectLabel(run: Pick<SubjectRun, "subjectType" | "lead" | "ticket">): string {
  return run.subjectType === "ticket"
    ? `Ticket ${run.ticket?.ref ?? "—"}`
    : `Contact ${run.lead?.hubspotContactId?.toString() ?? "—"}`;
}

/** The proposed disposition of a lead, or category of a ticket. */
export function proposedLabel(
  run: Pick<SubjectRun, "subjectType" | "proposedDisposition" | "output">,
): string {
  if (run.subjectType === "lead") return run.proposedDisposition ?? "—";
  const parsed = ticketRunResultSchema.shape.proposal.safeParse(
    (run.output as { proposal?: unknown } | null)?.proposal,
  );
  return parsed.success ? (parsed.data?.category ?? "—") : "—";
}

function Changes({ changes }: { changes: ApprovalDiff["changes"] }) {
  return (
    <div className="scroll">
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
    </div>
  );
}

function Checks({ checks }: { checks: ApprovalDiff["checks"] | TicketApprovalDiff["checks"] }) {
  if (checks.length === 0) return null;
  return (
    <>
      <p className="checks-label">Checks</p>
      <ul className="checks">
        {checks.map((check) => (
          <li key={check.name} data-passed={check.passed}>
            {`${check.name} ${check.passed ? "passed" : "FAILED"}`}
          </li>
        ))}
      </ul>
    </>
  );
}

function LeadProposal({ diff }: { diff: ApprovalDiff }) {
  const { proposal, changes, checks } = diff;
  return (
    <>
      <p className="verdict">
        <strong>{proposal.triage_disposition}</strong> · confidence {proposal.confidence} · route{" "}
        {proposal.route} · owner {proposal.owner}
      </p>
      <p className="rationale">{proposal.rationale}</p>
      <div className="proposal-tables">
        <Changes changes={changes} />
        <div className="scroll">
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
        </div>
      </div>
      <Checks checks={checks} />
    </>
  );
}

function TicketProposalView({ diff }: { diff: TicketApprovalDiff }) {
  const { proposal, changes, checks, outputCheck } = diff;
  const repeated = outputCheck?.repeated ?? [];
  return (
    <>
      {repeated.length > 0 && (
        <p>
          Held for review: the answer repeated data from the ticket (
          {repeated.map(({ where, kind }) => `${kind} in ${where}`).join(", ")}). The reply was
          withheld.
        </p>
      )}
      <p className="verdict">
        <strong>{proposal.category}</strong> · confidence {proposal.confidence} · impact{" "}
        {proposal.impact} · work blocked {proposal.work_blocked ? "yes" : "no"} · priority{" "}
        {proposal.priority} · team {proposal.team}
      </p>
      <p>
        Suggested reply: {proposal.suggested_reply ? "drafted" : "none"}. Ticket text, quotes and
        the draft aren't shown here; read them in the helpdesk.
      </p>
      <Changes changes={changes} />
      <Checks checks={checks} />
    </>
  );
}

/** The proposal behind one approval; a purged or unreadable one says so. */
export function Proposal({ subject, diff }: { subject: "lead" | "ticket"; diff: unknown }) {
  const unavailable = <p>The proposal text isn't available.</p>;
  if (subject === "ticket") {
    const parsed = ticketApprovalDiffSchema.safeParse(diff);
    return parsed.success ? <TicketProposalView diff={parsed.data} /> : unavailable;
  }
  const parsed = approvalDiffSchema.safeParse(diff);
  return parsed.success ? <LeadProposal diff={parsed.data} /> : unavailable;
}
