import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { approvalDiffSchema } from "@repo/agent-runtime";
import {
  type AdDestinationName,
  type ConfirmationKind,
  DISPOSITION_RULE_VERSION,
  type Disposition,
  type DispositionDecision,
  decideDisposition,
  platformEventName,
} from "@repo/core";
import type { Prisma, PrismaClient } from "@repo/db";
import { MICROSOFT_MAX_AGE_MS } from "@repo/dest-microsoft-ads";
import {
  ADJUSTMENT_TEMPLATE_VERSION,
  ADJUSTMENT_WINDOW_MS,
  adjustmentFileName,
  formatAdjustmentTime,
  MIN_ADJUSTMENT_AGE_MS,
  parseUtcOffset,
  renderRetractionFile,
} from "./adjustment-file.ts";
import type { ItemRecord } from "./review.ts";

/**
 * `pnpm ops corrections prepare` (PLAN Phase 12): from confirmed dispositions to correction batches that
 * wait for a person. It sends nothing.
 *
 * Per event of the lead:
 * - **Google, retraction:** a row of the upload file, once a real ingest of the original has left this
 *   machine. Where Google refused the original the row is still written and the item says
 *   `cannot_adjust_original_not_recorded`; where nothing was ever ingested there is no row, the item says
 *   the same, and delivery withholds the original from now on.
 * - **Google, restatement:** through Data Manager, only where the ledger shows the original as `accepted`.
 * - Both wait 24 hours after the conversion reached Google, and anything past 54 days is quarantined.
 * - **Microsoft** (ADR 0016): a retraction or restatement through its API, only where the ledger shows the
 *   original as `accepted`, 24 hours after it reached Microsoft and within 90 days.
 * - **Meta and TikTok:** whatever was sent is recorded as `not_correctable`.
 */
export interface Confirmation {
  kind: ConfirmationKind;
  by: string;
  at: Date;
  /** Where the evidence is: an approval ID, a ticket. */
  evidenceRef: string;
  /** An operator's words. Cleared by a privacy deletion. */
  note?: string;
}

interface Candidate {
  leadId: string;
  disposition: Disposition | string;
  hasEvidence: boolean;
  confirmation: Confirmation | null;
  /** A partial refund: which event, and its new total. */
  conversionEventId?: string;
  restatedTotal?: number;
}

export interface ManualDisposition {
  leadId: string;
  disposition: string;
  evidence: string;
  confirmedBy: string;
  conversionEventId?: string;
  restatedTotal?: number;
}

export interface PrepareOptions {
  /** Where upload files are written. */
  outDir: string;
  /** The offset adjustment times are written in. */
  utcOffset?: string;
  portalId?: bigint;
  /** A disposition a person states. Without it, dispositions are read from approvals and CRM changes. */
  manual?: ManualDisposition;
  now?: () => Date;
  transaction?: { timeout: number; maxWait: number };
}

export interface PreparedBatch {
  id: string;
  destination: AdDestinationName;
  path: "ui_file" | "data_manager" | "microsoft_api" | "not_correctable";
  items: { conversionEventId: string; status: string; inFile: boolean; why: string }[];
  filePath: string | null;
}

export interface PrepareResult {
  ruleVersion: string;
  /** What the map said for each candidate. */
  decisions: (DispositionDecision & { leadId: string })[];
  batches: PreparedBatch[];
  /** Events that need an item later: run `prepare` again after `until`. */
  waiting: { conversionEventId: string; why: string; until: Date | null }[];
  /** Candidates or events nothing was made for, and why. */
  skipped: { leadId: string; conversionEventId?: string; why: string }[];
}

type Tx = Prisma.TransactionClient;

async function candidatesFrom(tx: Tx, portalId: bigint | undefined): Promise<Candidate[]> {
  const lead = portalId === undefined ? {} : { hubspotPortalId: portalId };
  const found = new Map<string, Candidate>();
  const approvals = await tx.approval.findMany({
    where: {
      decision: "approved",
      NOT: { approver: "privacy-purge" },
      agentRun: { lead, proposedDisposition: { in: ["spam", "duplicate"] } },
    },
    include: { agentRun: { select: { leadId: true, proposedDisposition: true } } },
    orderBy: { decidedAt: "asc" },
  });
  for (const approval of approvals) {
    const { leadId } = approval.agentRun;
    // Never null here: only a lead's run has a disposition (the `agent_run_one_subject` CHECK).
    if (!leadId) continue;
    const diff = approvalDiffSchema.safeParse(approval.diff);
    const evidence = diff.success ? diff.data.proposal.extracted.length : 0;
    found.set(leadId, {
      leadId,
      disposition: approval.agentRun.proposedDisposition as string,
      hasEvidence: evidence > 0,
      confirmation: {
        kind: "agent_proposal_and_approval",
        by: approval.approver as string,
        at: approval.decidedAt as Date,
        evidenceRef: `approval:${approval.id}`,
      },
    });
  }

  // The latest label the CRM holds, per contact: it can withdraw a confirmation, or raise a candidate.
  const changes = await tx.crmEvent.findMany({
    where: {
      propertyName: "triage_disposition",
      ...(portalId === undefined ? {} : { portalId }),
    },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
  });
  const latest = new Map(changes.map((c) => [`${c.portalId}:${c.objectId}`, c]));
  for (const change of latest.values()) {
    const owner = await tx.lead.findUnique({
      where: {
        hubspotPortalId_hubspotContactId: {
          hubspotPortalId: change.portalId,
          hubspotContactId: change.objectId,
        },
      },
      select: { id: true },
    });
    if (!owner) continue;
    const approved = found.get(owner.id);
    const label = change.propertyValue ?? "";
    if (approved) {
      const confirmedAt = approved.confirmation?.at as Date;
      if (change.occurredAt > confirmedAt && label !== approved.disposition) {
        // Someone changed their mind: nothing is confirmed any more.
        found.set(owner.id, { ...approved, disposition: "unknown", confirmation: null });
      }
    } else if (label === "spam" || label === "duplicate") {
      // A label alone carries no evidence.
      found.set(owner.id, {
        leadId: owner.id,
        disposition: label,
        hasEvidence: false,
        confirmation: null,
      });
    }
  }
  return [...found.values()];
}

function manualCandidate(manual: ManualDisposition, now: Date): Candidate {
  const note = manual.evidence.trim();
  const by = manual.confirmedBy.trim();
  return {
    leadId: manual.leadId,
    disposition: manual.disposition,
    hasEvidence: note !== "",
    confirmation: by
      ? { kind: "person", by, at: now, evidenceRef: "operator", ...(note ? { note } : {}) }
      : null,
    conversionEventId: manual.conversionEventId,
    restatedTotal: manual.restatedTotal,
  };
}

const eventsOf = (tx: Tx, leadId: string) =>
  tx.conversionEvent.findMany({
    where: { leadId },
    include: {
      lead: { include: { site: true } },
      deliveryStatuses: true,
      deliveryAttempts: { orderBy: { id: "asc" } },
      correctionItems: { include: { batch: { select: { decision: true, destination: true } } } },
    },
    orderBy: [{ eventTime: "asc" }, { id: "asc" }],
  });
type Event = Awaited<ReturnType<typeof eventsOf>>[number];

/** Platforms with no way to retract or restate a sent event, in words. */
const NOT_CORRECTABLE = {
  meta: "not correctable on Meta: the Conversions API has no retraction or restatement",
  tiktok: "not correctable on TikTok: the Events API documents no retraction or restatement",
} as const;

/** What the ledger knows about the original at one destination. */
function original(event: Event, destination: AdDestinationName) {
  const status = event.deliveryStatuses.find((s) => s.destination === destination);
  const sends = event.deliveryAttempts.filter(
    (a) => a.destination === destination && a.mode !== "validate_only",
  );
  const state = status?.state ?? "not_routed";
  return {
    state,
    reason: status?.reason ?? null,
    ingestSent: sends.length > 0,
    sentAt: sends[0]?.startedAt ?? null,
    /** Another job is sending it right now. */
    inFlight: state === "pending" && status?.reason === "sending",
    /** The platform has it, may have it, or was sent it. */
    mayHaveIt: sends.length > 0 || ["accepted", "partial", "duplicate", "unknown"].includes(state),
  };
}

interface Draft {
  conversionEventId: string;
  destination: AdDestinationName;
  path: PreparedBatch["path"];
  kind: "retract" | "restate";
  reason: "spam" | "test" | "refund";
  status: string;
  restatedValue: number | null;
  currency: string | null;
  record: ItemRecord;
}

export async function prepareCorrections(
  prisma: PrismaClient,
  options: PrepareOptions,
): Promise<PrepareResult> {
  const now = options.now?.() ?? new Date();
  const utcOffset = options.utcOffset ?? "+0000";
  parseUtcOffset(utcOffset);
  const ruleVersion = `${DISPOSITION_RULE_VERSION}+${ADJUSTMENT_TEMPLATE_VERSION}`;
  const files: { path: string; content: string }[] = [];

  const result = await prisma.$transaction(async (tx) => {
    // One preparation at a time, so no event gets two items.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('corrections:prepare', 0))`;
    const out: PrepareResult = {
      ruleVersion,
      decisions: [],
      batches: [],
      waiting: [],
      skipped: [],
    };
    const candidates = options.manual
      ? [manualCandidate(options.manual, now)]
      : await candidatesFrom(tx, options.portalId);
    const drafts: Draft[] = [];

    for (const candidate of candidates) {
      const { leadId, confirmation } = candidate;
      const decision = decideDisposition({
        disposition: candidate.disposition,
        hasEvidence: candidate.hasEvidence,
        confirmation: confirmation?.kind ?? null,
      });
      out.decisions.push({ leadId, ...decision });
      if ((decision.action !== "retract" && decision.action !== "restate") || !confirmation) {
        continue;
      }
      const restate = decision.action === "restate";
      let events = await eventsOf(tx, leadId);
      if (restate) {
        events = events.filter((e) => e.id === candidate.conversionEventId);
        if (events.length === 0) {
          out.skipped.push({ leadId, why: "a restatement needs one of this lead's events" });
        }
      }

      for (const event of events) {
        const skip = (why: string) =>
          out.skipped.push({ leadId, conversionEventId: event.id, why });
        const live = event.correctionItems.filter((item) => item.batch.decision !== "rejected");
        const total = candidate.restatedTotal;
        if (restate) {
          const value = event.value === null ? null : Number(event.value);
          if (event.lead.site?.sensitive) {
            skip("a sensitive site sends only its fixed table values (ADR 0005, R6)");
            continue;
          }
          if (value === null || total === undefined || !(total > 0 && total < value)) {
            skip(
              `a partial refund needs a new total above 0 and below the recorded value ${value ?? "(none)"}`,
            );
            continue;
          }
          if (live.some((item) => item.kind === "retract")) {
            skip("a retraction of this event is already prepared");
            continue;
          }
        }
        const done = (destination: AdDestinationName) =>
          live.some(
            (item) =>
              item.kind === decision.action &&
              item.batch.destination === destination &&
              (!restate || Number(item.restatedValue) === total),
          );
        const base = (destination: AdDestinationName) => {
          const state = original(event, destination);
          return {
            conversionEventId: event.id,
            destination,
            kind: decision.action as "retract" | "restate",
            reason: (restate ? "refund" : decision.disposition) as Draft["reason"],
            restatedValue: restate ? (total as number) : null,
            currency: restate ? event.currency : null,
            record: {
              confirmation: { ...confirmation, at: confirmation.at.toISOString() },
              original: { state: state.state, ingestSent: state.ingestSent, reason: state.reason },
              deadline: new Date(
                event.eventTime.getTime() +
                  (destination === "microsoft" ? MICROSOFT_MAX_AGE_MS : ADJUSTMENT_WINDOW_MS),
              ).toISOString(),
              why: "",
            } as ItemRecord,
          };
        };

        const waitFor = (why: string, until: Date | null) =>
          out.waiting.push({ conversionEventId: event.id, why, until });

        for (const destination of ["meta", "tiktok"] as const) {
          if (original(event, destination).mayHaveIt && !done(destination)) {
            const draft = base(destination);
            draft.record.why = NOT_CORRECTABLE[destination];
            drafts.push({ ...draft, path: "not_correctable", status: "not_correctable" });
          }
        }

        const microsoft = original(event, "microsoft");
        // Nothing sent: no item. Delivery withholds a retracted lead's events from then on.
        if (microsoft.mayHaveIt && !done("microsoft")) {
          const draft = base("microsoft");
          const add = (status: string, why: string) => {
            draft.record.why = why;
            drafts.push({ ...draft, path: "microsoft_api", status });
          };
          const reached = Math.max(event.eventTime.getTime(), microsoft.sentAt?.getTime() ?? 0);
          if (microsoft.state === "pending" || microsoft.state === "unknown") {
            waitFor(`Microsoft's answer for the original is still ${microsoft.state}`, null);
          } else if (microsoft.state !== "accepted" && microsoft.state !== "duplicate") {
            add(
              "cannot_adjust_original_not_recorded",
              `the ledger shows the original as ${microsoft.state}, not accepted`,
            );
          } else if (now.getTime() - event.eventTime.getTime() > MICROSOFT_MAX_AGE_MS) {
            add("quarantined_outside_window", "older than the 90 days Microsoft takes");
          } else if (now.getTime() - reached < MIN_ADJUSTMENT_AGE_MS) {
            waitFor(
              "less than 24 hours since the conversion reached Microsoft",
              new Date(reached + MIN_ADJUSTMENT_AGE_MS),
            );
          } else {
            add("prepared", `${decision.action}: the ledger shows the original as accepted`);
          }
        }

        if (done("google")) {
          skip("already has a correction item for Google");
          continue;
        }
        const google = original(event, "google");
        const draft = base("google");
        const path = restate ? "data_manager" : "ui_file";
        const add = (status: string, why: string) => {
          draft.record.why = why;
          drafts.push({ ...draft, path, status });
        };
        if (google.inFlight) {
          waitFor("the original is being sent right now", null);
          continue;
        }
        if (restate) {
          if (google.state === "pending" && google.ingestSent) {
            waitFor("Google hasn't answered for the original yet", null);
            continue;
          }
          if (google.state !== "accepted") {
            add(
              "cannot_adjust_original_not_recorded",
              `the ledger shows the original as ${google.state}, not accepted; a restatement would create a new conversion`,
            );
            continue;
          }
        } else if (!google.mayHaveIt) {
          add(
            "cannot_adjust_original_not_recorded",
            `nothing was ever ingested (${google.state}): no row, and delivery now withholds it`,
          );
          continue;
        }
        if (now.getTime() - event.eventTime.getTime() > ADJUSTMENT_WINDOW_MS) {
          add(
            "quarantined_outside_window",
            "older than the 54 days Google processes adjustments for",
          );
          continue;
        }
        const reached = Math.max(event.eventTime.getTime(), google.sentAt?.getTime() ?? 0);
        if (now.getTime() - reached < MIN_ADJUSTMENT_AGE_MS) {
          waitFor(
            "less than 24 hours since the conversion reached Google",
            new Date(reached + MIN_ADJUSTMENT_AGE_MS),
          );
          continue;
        }
        if (restate) {
          add("prepared", "the original is accepted: restate its total through Data Manager");
          continue;
        }
        const site = event.lead.site;
        if (!site) {
          skip("the lead has no site, so the conversion action's name isn't known");
          continue;
        }
        // When we learned of it; a confirmation older than the conversion can't date its adjustment.
        const learned = confirmation.at > event.eventTime ? confirmation.at : now;
        draft.record.row = {
          orderId: event.eventId,
          conversionName: platformEventName("google", event.action, site.sensitive),
          adjustmentTime: formatAdjustmentTime(learned, utcOffset),
        };
        if (google.state === "rejected") {
          add(
            "cannot_adjust_original_not_recorded",
            `Google refused the original (${google.reason}); the row is in the file and can adjust nothing`,
          );
        } else {
          add("prepared", `retract: the ledger shows the original as ${google.state}`);
        }
      }
    }

    const groups = new Map<string, Draft[]>();
    for (const draft of drafts) {
      const key = `${draft.destination}:${draft.path}`;
      groups.set(key, [...(groups.get(key) ?? []), draft]);
    }
    for (const group of groups.values()) {
      const [{ destination, path }] = group as [Draft, ...Draft[]];
      const batch = await tx.correctionBatch.create({
        data: { destination, path, ruleVersion, createdAt: now },
      });
      await tx.correctionItem.createMany({
        data: group.map((d) => ({
          batchId: batch.id,
          conversionEventId: d.conversionEventId,
          kind: d.kind,
          reason: d.reason,
          restatedValue: d.restatedValue,
          currency: d.currency,
          status: d.status,
          result: d.record as unknown as Prisma.InputJsonValue,
          createdAt: now,
        })),
      });
      const rows = group.flatMap((d) => (d.record.row ? [d.record.row] : []));
      let filePath: string | null = null;
      if (path === "ui_file" && rows.length > 0) {
        const content = renderRetractionFile(rows);
        filePath = join(options.outDir, adjustmentFileName(ruleVersion, batch.id, content));
        files.push({ path: filePath, content });
        await tx.correctionBatch.update({ where: { id: batch.id }, data: { filePath } });
      }
      out.batches.push({
        id: batch.id,
        destination,
        path,
        filePath,
        items: group.map((d) => ({
          conversionEventId: d.conversionEventId,
          status: d.status,
          inFile: d.record.row !== undefined,
          why: d.record.why,
        })),
      });
    }
    return out;
  }, options.transaction ?? { timeout: 30_000, maxWait: 10_000 });

  // After the commit: a file only for a batch that exists. `corrections export` writes it again if needed.
  if (files.length > 0) await mkdir(options.outDir, { recursive: true });
  for (const file of files) await writeFile(file.path, file.content, "utf8");
  return result;
}
