import {
  AD_DESTINATIONS,
  type AdDestinationName,
  ERROR_CLASSES,
  SIGNAL_VERSION,
  type SiteVertical,
  stageConversion,
} from "@repo/core";
import {
  GOHIGHLEVEL_MAPPING_VERSION,
  type GoHighLevelConfig,
  gohighlevelStage,
  judgedFields,
} from "@repo/crm-gohighlevel";
import { CLOSED_WON_STAGE } from "@repo/crm-hubspot";
import {
  SALESFORCE_MAPPING_VERSION,
  type SalesforceConfig,
  salesforceStage,
} from "@repo/crm-salesforce";
import {
  CONVERSION_GOOGLE_QUEUE,
  CONVERSION_META_QUEUE,
  CONVERSION_MICROSOFT_QUEUE,
  CONVERSION_RECORD_QUEUE,
  CONVERSION_TIKTOK_QUEUE,
} from "@repo/queue";
import { dateInZone } from "./dates.ts";
import type { CrmChangeFact, EventFact, Facts, JobFact, LeadFactRow } from "./facts.ts";
import { type Bucket, type Hop, RECONCILIATION_RULE_VERSION, SETTLE_MINUTES } from "./rules.ts";

/**
 * Put every record at every hop it reaches into one bucket, with one reason. Pure: facts in, placements out.
 * A record with no recorded cause is **unexplained**, never guessed into a bucket.
 */
export interface Placement {
  hop: Hop;
  clickDate: string;
  action: string;
  destination: "all" | AdDestinationName;
  bucket: Bucket;
  /** Empty exactly when `bucket` is `passed`. */
  reason: string;
  ruleVersion: string | null;
  recordId: string;
}

export interface Unexplained {
  hop: Hop;
  clickDate: string;
  destination: "all" | AdDestinationName;
  recordId: string;
  why: string;
}

export interface ClassifyOptions {
  timeZone: string;
  now: Date;
  /** `portalId` → that account's "Meeting showed" deal stage ID. */
  showedStageIds?: ReadonlyMap<string, string>;
  /**
   * The org's stage mapping settings. Without them, a Salesforce change no worker has an answer for can't be
   * told apart from one that converts nothing, and is reported as unexplained.
   */
  salesforce?: SalesforceConfig;
  /** The same, for GoHighLevel. */
  gohighlevel?: GoHighLevelConfig;
}

export interface Classified {
  placements: Placement[];
  unexplained: Unexplained[];
}

const QUEUE: Record<AdDestinationName, string> = {
  google: CONVERSION_GOOGLE_QUEUE,
  meta: CONVERSION_META_QUEUE,
  microsoft: CONVERSION_MICROSOFT_QUEUE,
  tiktok: CONVERSION_TIKTOK_QUEUE,
};

/**
 * Destinations added by `routing-3`: an event recorded under an earlier version was never queued for them.
 */
const ADDED_LATER: readonly AdDestinationName[] = ["microsoft", "tiktok"];
const EARLIER_RULES: readonly string[] = ["routing-1", "routing-2"];

const isDead = (job: JobFact) => job.deadLetter || job.state === "failed";
const isLive = (job: JobFact) =>
  !job.deadLetter && ["created", "retry", "active"].includes(job.state);

function group<T>(items: readonly T[], key: (item: T) => string | null | undefined) {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (!k) continue;
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
}

const text = (value: unknown) => (typeof value === "string" ? value : null);

/** A recorded reason as a code: letters and underscores only, so no value from a record can ride along. */
const code = (reason: string) =>
  reason
    .split(":")[0]
    ?.toLowerCase()
    .replaceAll(/[^a-z]+/g, "_")
    .replaceAll(/^_|_$/g, "")
    .slice(0, 40) || "unnamed";

/** The error class a ledger reason starts with (`config: …`), if it is one. */
function errorClassIn(reason: string): string | null {
  const [first = ""] = reason.split(":");
  return (ERROR_CLASSES as readonly string[]).includes(first) ? first : null;
}

/** The class a failed job left in its output (Phase 11), added to the reason when there is one. */
function withClass(reason: string, jobs: readonly JobFact[]): string {
  const found = jobs
    .map((j) => text(j.output?.errorClass))
    .find((c) => c && (ERROR_CLASSES as readonly string[]).includes(c));
  return found ? `${reason}:${found}` : reason;
}

type Stage = "mql" | "sql" | "showed" | "won";
const STAGE_ACTIONS: Record<"rehab" | "default", Record<Stage, string>> = {
  default: { mql: "mql", sql: "sql_accepted", showed: "showed", won: "closed_won" },
  rehab: { mql: "qualified_call", sql: "verified", showed: "showed", won: "admit" },
};

/** The sales stage a change names, if it names one (the same filter the recording worker applies first). */
export function stageOfChange(
  change: Pick<CrmChangeFact, "objectType" | "property" | "value" | "portalId">,
  showedStageIds?: ReadonlyMap<string, string>,
): Stage | "spam_or_duplicate" | null {
  const { objectType, property, value } = change;
  if (objectType === "deal") {
    if (property !== "dealstage") return null;
    if (value === CLOSED_WON_STAGE) return "won";
    return value && value === showedStageIds?.get(change.portalId.toString()) ? "showed" : null;
  }
  if (property === "triage_disposition") {
    if (value === "qualified") return "mql";
    return value === "spam" || value === "duplicate" ? "spam_or_duplicate" : null;
  }
  if (property !== "lifecyclestage") return null;
  if (value === "marketingqualifiedlead") return "mql";
  return value === "salesqualifiedlead" ? "sql" : null;
}

/** The recording worker's own skip reasons (packages/destinations/delivery) → a reconciliation reason. */
export function skipReason(reason: string): { bucket: Bucket; reason: string } {
  const excluded = (r: string) => ({ bucket: "excluded_by_policy" as const, reason: r });
  const lost = (r: string) => ({ bucket: "lost_or_pending" as const, reason: r });
  if (reason === "no rule for this change") return excluded("no_rule_for_change");
  if (reason.startsWith("a sales outcome needs")) return excluded("not_a_sales_outcome");
  if (reason.startsWith("qualified was set through the API"))
    return excluded("unapproved_disposition");
  if (reason.startsWith("disposition ")) return excluded("disposition_not_a_conversion");
  if (reason.startsWith("correction_candidate")) return excluded("correction_candidate");
  if (reason === "privacy_deleted") return excluded("privacy_deleted");
  if (/^deal_has_(no|several)_contacts?$/.test(reason)) return excluded("deal_contact_unclear");
  if (["no_email", "email_not_reserved", "contact_merged"].includes(reason))
    return excluded("contact_not_eligible");
  if (reason === "no_site") return lost("no_site");
  if (reason === "no_install") return lost("no_hubspot_install");
  if (["deal_not_found", "contact_not_found", "crm_event_not_found"].includes(reason))
    return lost("source_record_missing");
  return lost(`recording_failed:${code(reason)}`);
}

const ruleFor = (reason: string) =>
  ["privacy_deleted", "contact_not_eligible", "already_counted"].includes(reason)
    ? RECONCILIATION_RULE_VERSION
    : SIGNAL_VERSION;

export function classify(facts: Facts, options: ClassifyOptions): Classified {
  const { timeZone, now, showedStageIds } = options;
  const placements: Placement[] = [];
  const unexplained: Unexplained[] = [];
  const date = (instant: Date) => dateInZone(instant, timeZone);
  const recent = (instant: Date) => now.getTime() - instant.getTime() < SETTLE_MINUTES * 60_000;

  type Base = Pick<Placement, "hop" | "clickDate" | "action" | "destination" | "recordId">;
  const passed = (base: Base) =>
    placements.push({ ...base, bucket: "passed", reason: "", ruleVersion: null });
  const excluded = (base: Base, reason: string, ruleVersion = RECONCILIATION_RULE_VERSION) =>
    placements.push({ ...base, bucket: "excluded_by_policy", reason, ruleVersion });
  const lost = (base: Base, reason: string) =>
    placements.push({ ...base, bucket: "lost_or_pending", reason, ruleVersion: null });
  const noCause = ({ hop, clickDate, destination, recordId }: Base, why: string) =>
    unexplained.push({ hop, clickDate, destination, recordId, why });

  const leadById = new Map(facts.leads.map((lead) => [lead.id, lead]));
  const leadDate = (lead: LeadFactRow) => date(lead.clickAt ?? lead.submittedAt);
  const eventById = new Map(facts.events.map((event) => [event.id, event]));
  const eventsByLead = group(facts.events, (e) => e.leadId);
  const eventByChange = new Map(
    facts.events.flatMap((e) => (e.crmEventId === null ? [] : [[e.crmEventId.toString(), e]])),
  );
  const changesByLead = group(facts.changes, (c) => c.leadId);
  const jobsByChange = group(facts.jobs, (j) => text(j.data.crmEventId));
  const jobsByEvent = group(facts.jobs, (j) => text(j.data.conversionEventId));
  const jobsMaking = group(facts.jobs, (j) => text(j.output?.conversionEventId));
  const jobsByLead = group(facts.jobs, (j) => text(j.data.leadId));
  const jobsBySalesforce = group(facts.jobs, (j) => text(j.data.changeId));
  const salesforceByEvent = group(facts.salesforce, (c) => c.conversionEventId);
  const jobsByGoHighLevel = group(facts.jobs, (j) => text(j.data.ghlChangeId));
  const gohighlevelByEvent = group(facts.gohighlevel, (c) => c.conversionEventId);

  // Visits.
  for (const session of facts.sessions) {
    const base: Base = {
      hop: "sessions",
      clickDate: date(session.firstSeenAt),
      action: "all",
      destination: "all",
      recordId: session.id,
    };
    if (session.hasLead) passed(base);
    else if (session.purged) excluded(base, "privacy_deleted");
    else if (recent(session.lastSeenAt)) lost(base, "too_recent");
    else excluded(base, "no_form_submission");
  }

  // Leads, and leads with a contact.
  for (const lead of facts.leads) {
    const base: Base = {
      hop: "leads",
      clickDate: leadDate(lead),
      action: "all",
      destination: "all",
      recordId: lead.id,
    };
    if (lead.contactId !== null) {
      passed(base);
      const contact: Base = { ...base, hop: "hubspot_contacts" };
      const staged =
        (changesByLead.get(lead.id) ?? []).some((c) => stageOfChange(c, showedStageIds)) ||
        (eventsByLead.get(lead.id) ?? []).some(
          (e) =>
            e.crmEventId !== null || salesforceByEvent.has(e.id) || gohighlevelByEvent.has(e.id),
        );
      if (staged) passed(contact);
      else if (lead.purged) excluded(contact, "privacy_deleted");
      else if (lead.disposition && lead.disposition !== "qualified")
        excluded(contact, "not_qualified");
      else lost(contact, "no_stage_change_yet");
      continue;
    }
    const jobs = jobsByLead.get(lead.id) ?? [];
    const answered = jobs.map((j) => j.output).find((o) => o?.outcome);
    if (lead.purged) excluded(base, "privacy_deleted");
    else if (lead.source === "web_form" && lead.targetPortalId === null)
      excluded(base, "no_hubspot_portal_configured");
    else if (lead.repeatSubmission || answered?.outcome === "contact_held_by_other_lead")
      excluded(base, "repeat_submission");
    else if (jobs.some(isLive)) lost(base, "contact_upsert_pending");
    else if (jobs.some(isDead)) lost(base, withClass("contact_upsert_dead_lettered", jobs));
    else if (recent(lead.submittedAt)) lost(base, "too_recent");
    else noCause(base, "a lead with no HubSpot contact, no upsert job and no recorded reason");
  }

  // HubSpot changes that should be looked at for a conversion.
  for (const change of facts.changes) {
    const lead = change.leadId ? leadById.get(change.leadId) : undefined;
    const made = eventByChange.get(change.id.toString());
    const stage = stageOfChange(change, showedStageIds);
    const actions = STAGE_ACTIONS[lead?.site?.vertical === "rehab" ? "rehab" : "default"];
    const base: Base = {
      hop: "stage_events",
      clickDate: made?.clickAt
        ? date(made.clickAt)
        : lead
          ? leadDate(lead)
          : date(change.occurredAt),
      action: made?.action ?? (stage && stage !== "spam_or_duplicate" ? actions[stage] : "all"),
      destination: "all",
      recordId: change.id.toString(),
    };
    if (made) {
      passed(base);
      continue;
    }
    if (lead?.purged) {
      excluded(base, "privacy_deleted");
      continue;
    }
    const jobs = jobsByChange.get(change.id.toString()) ?? [];
    const skip = jobs.map((j) => j.output).find((o) => o?.outcome === "skipped");
    const other = jobs
      .map((j) => text(j.output?.conversionEventId))
      .find((id) => id && eventById.has(id));
    if (typeof skip?.reason === "string") {
      const mapped = skipReason(skip.reason);
      if (mapped.bucket === "excluded_by_policy")
        excluded(base, mapped.reason, ruleFor(mapped.reason));
      else lost(base, mapped.reason);
    } else if (other) excluded(base, "already_counted");
    else if (jobs.some(isLive)) lost(base, "recording_pending");
    else if (jobs.some(isDead)) lost(base, withClass("recording_dead_lettered", jobs));
    else if (!stage) excluded(base, "no_rule_for_change", SIGNAL_VERSION);
    else if (recent(change.occurredAt)) lost(base, "too_recent");
    else
      noCause(
        base,
        "a sales stage change with no conversion, no queued job and no recorded reason",
      );
  }

  // Salesforce changes, at the same hop. One conversion per record and stage: the first change that points
  // at it passed, unless a HubSpot change made it; the others repeat it.
  const counted = new Set<string>();
  for (const change of facts.salesforce) {
    const lead = change.leadId ? leadById.get(change.leadId) : undefined;
    const made = change.conversionEventId ? eventById.get(change.conversionEventId) : undefined;
    const stage = options.salesforce ? salesforceStage(change, options.salesforce) : null;
    const vertical = (lead?.site?.vertical ?? "b2b_saas") as SiteVertical;
    const recordId = `sf:${change.id}`;
    const base: Base = {
      hop: "stage_events",
      clickDate: made?.clickAt
        ? date(made.clickAt)
        : lead
          ? leadDate(lead)
          : date(change.occurredAt),
      action: made?.action ?? (stage ? stageConversion(vertical, stage).action : "all"),
      destination: "all",
      recordId,
    };
    if (made) {
      if (made.crmEventId !== null || counted.has(made.id)) excluded(base, "already_counted");
      else passed(base);
      counted.add(made.id);
      continue;
    }
    if (lead?.purged) {
      excluded(base, "privacy_deleted");
      continue;
    }
    // A gap converts nothing and carries no stage: what it hid is for a person to check.
    if (change.rereadStatus) {
      lost(base, "salesforce_gap");
      continue;
    }
    const jobs = jobsBySalesforce.get(change.id.toString()) ?? [];
    const outcome =
      change.outcome ??
      text(jobs.map((j) => j.output).find((o) => o?.outcome === "skipped")?.reason);
    if (jobs.some(isLive)) lost(base, "recording_pending");
    else if (outcome === "own_change") excluded(base, outcome, SALESFORCE_MAPPING_VERSION);
    else if (outcome === "not_a_sales_user") excluded(base, outcome, SALESFORCE_MAPPING_VERSION);
    else if (outcome === "no_stage_change")
      excluded(base, "no_rule_for_change", SALESFORCE_MAPPING_VERSION);
    else if (outcome === "privacy_deleted") excluded(base, outcome);
    else if (outcome === "not_linked") lost(base, "salesforce_record_not_linked");
    else if (outcome === "no_site") lost(base, outcome);
    else if (outcome) lost(base, `recording_failed:${code(outcome)}`);
    else if (jobs.some(isDead)) lost(base, withClass("recording_dead_lettered", jobs));
    else if (options.salesforce && !stage)
      excluded(base, "no_rule_for_change", SALESFORCE_MAPPING_VERSION);
    else if (recent(change.occurredAt)) lost(base, "too_recent");
    else
      noCause(
        base,
        options.salesforce
          ? "a Salesforce stage change with no conversion, no queued job and no recorded reason"
          : "a Salesforce change with no recorded reason (no Salesforce settings were given)",
      );
  }

  // GoHighLevel's opportunity events, the same way; `counted` is shared, so one conversion passes once
  // whichever CRMs point at it.
  for (const change of facts.gohighlevel) {
    const lead = change.leadId ? leadById.get(change.leadId) : undefined;
    const made = change.conversionEventId ? eventById.get(change.conversionEventId) : undefined;
    const stage = options.gohighlevel ? gohighlevelStage(change, options.gohighlevel) : null;
    const vertical = (lead?.site?.vertical ?? "b2b_saas") as SiteVertical;
    const base: Base = {
      hop: "stage_events",
      clickDate: made?.clickAt
        ? date(made.clickAt)
        : lead
          ? leadDate(lead)
          : date(change.occurredAt),
      action: made?.action ?? (stage ? stageConversion(vertical, stage).action : "all"),
      destination: "all",
      recordId: `ghl:${change.id}`,
    };
    if (made) {
      if (made.crmEventId !== null || counted.has(made.id)) excluded(base, "already_counted");
      else passed(base);
      counted.add(made.id);
      continue;
    }
    if (lead?.purged) {
      excluded(base, "privacy_deleted");
      continue;
    }
    const jobs = jobsByGoHighLevel.get(change.id.toString()) ?? [];
    const outcome =
      change.outcome ??
      text(jobs.map((j) => j.output).find((o) => o?.outcome === "skipped")?.reason);
    const judged = judgedFields(change.eventType);
    const incomplete =
      (judged.stage && !change.pipelineStageId) || (judged.status && !change.status);
    if (jobs.some(isLive)) lost(base, "recording_pending");
    else if (outcome === "own_change" || outcome === "not_a_sales_pipeline")
      excluded(base, outcome, GOHIGHLEVEL_MAPPING_VERSION);
    else if (outcome === "no_stage_change")
      excluded(base, "no_rule_for_change", GOHIGHLEVEL_MAPPING_VERSION);
    else if (outcome === "privacy_deleted") excluded(base, outcome);
    else if (outcome === "not_linked") lost(base, "gohighlevel_contact_not_linked");
    else if (outcome === "field_missing") lost(base, "gohighlevel_field_missing");
    else if (outcome === "no_site") lost(base, outcome);
    else if (outcome) lost(base, `recording_failed:${code(outcome)}`);
    else if (jobs.some(isDead)) lost(base, withClass("recording_dead_lettered", jobs));
    else if (options.gohighlevel && !stage && !incomplete)
      excluded(base, "no_rule_for_change", GOHIGHLEVEL_MAPPING_VERSION);
    else if (recent(change.occurredAt)) lost(base, "too_recent");
    else
      noCause(
        base,
        options.gohighlevel
          ? "a GoHighLevel stage change with no conversion, no queued job and no recorded reason"
          : "a GoHighLevel change with no recorded reason (no GoHighLevel settings were given)",
      );
  }

  // A web form's own `lead` conversion is written in the lead's transaction: it can't be missing.
  for (const lead of facts.leads) {
    if (lead.source !== "web_form" || lead.purged) continue;
    const own = (eventsByLead.get(lead.id) ?? []).some(
      (e) => e.action === "lead" && e.recordedBy === "website",
    );
    if (own) continue;
    for (const destination of AD_DESTINATIONS) {
      noCause(
        {
          hop: "conversion_events",
          clickDate: leadDate(lead),
          action: "lead",
          destination,
          recordId: lead.id,
        },
        "a web-form lead with no website lead conversion",
      );
    }
  }

  // Each conversion at each destination.
  for (const event of facts.events) {
    const lead = leadById.get(event.leadId);
    const clickDate = event.clickAt
      ? date(event.clickAt)
      : lead
        ? leadDate(lead)
        : date(event.eventTime);
    for (const destination of AD_DESTINATIONS) {
      delivery(event, lead, destination, {
        clickDate,
        action: event.action,
        destination,
        recordId: event.id,
      });
    }
  }

  function delivery(
    event: EventFact,
    lead: LeadFactRow | undefined,
    destination: AdDestinationName,
    key: Omit<Base, "hop">,
  ) {
    const at = (hop: Hop): Base => ({ ...key, hop });
    /** The row stopped at `hop`: it passed the delivery hops before it. */
    const reach = (hop: "conversion_events" | "sent" | "platform_status"): Base => {
      if (hop !== "conversion_events") passed(at("conversion_events"));
      if (hop === "platform_status") passed(at("sent"));
      return at(hop);
    };
    const status = event.deliveryStatuses.find((s) => s.destination === destination);
    const attempts = event.deliveryAttempts.filter((a) => a.destination === destination);
    const sends = attempts.filter((a) => a.mode !== "validate_only");
    const checks = event.deliveryChecks.filter((c) => c.destination === destination);
    const jobs = [
      ...(jobsByEvent.get(event.id) ?? []),
      ...(jobsMaking.get(event.id) ?? []),
      ...(event.crmEventId === null ? [] : (jobsByChange.get(event.crmEventId.toString()) ?? [])),
      ...(salesforceByEvent.get(event.id) ?? []).flatMap(
        (c) => jobsBySalesforce.get(c.id.toString()) ?? [],
      ),
      ...(gohighlevelByEvent.get(event.id) ?? []).flatMap(
        (c) => jobsByGoHighLevel.get(c.id.toString()) ?? [],
      ),
      // A job still recording or fanning out stands for every destination.
    ].filter((j) => j.queue === QUEUE[destination] || j.queue === CONVERSION_RECORD_QUEUE);
    const live = jobs.some(isLive);
    const dead = !live && jobs.some(isDead);

    if (!status) {
      if (lead?.purged) excluded(at("conversion_events"), "privacy_deleted");
      else if (dead) lost(at("conversion_events"), withClass("dead_lettered", jobs));
      else if (live) lost(at("conversion_events"), "not_yet_processed");
      else if (ADDED_LATER.includes(destination) && EARLIER_RULES.includes(event.ruleVersion ?? ""))
        excluded(
          at("conversion_events"),
          "recorded_before_destination",
          RECONCILIATION_RULE_VERSION,
        );
      else if (recent(event.eventTime)) lost(at("conversion_events"), "too_recent");
      else noCause(at("conversion_events"), "no delivery status and no queued job");
      return;
    }
    const reason = status.reason ?? "";
    const claims = (what: string) =>
      noCause(at("conversion_events"), `marked ${what} with no send on record`);

    switch (status.state as string) {
      case "not_sent_policy":
        if (!reason) noCause(at("conversion_events"), "withheld with no reason");
        else
          excluded(
            at("conversion_events"),
            reason,
            status.ruleVersion ?? event.ruleVersion ?? RECONCILIATION_RULE_VERSION,
          );
        return;
      case "accepted":
      case "duplicate": {
        const proof =
          sends.length > 0 &&
          (status.state === "duplicate" ||
            sends.some((a) => a.status === "accepted" || a.status === "duplicate") ||
            checks.some((c) => c.state === "accepted"));
        if (!proof) return claims(status.state);
        passed(reach("platform_status"));
        return;
      }
      case "partial":
        if (attempts.length === 0) return claims("partial");
        lost(reach("platform_status"), "partial");
        return;
      case "rejected": {
        if (reason.startsWith("local_validation"))
          return void lost(at("conversion_events"), "local_validation");
        if (checks.some((c) => c.state === "rejected"))
          return void lost(reach("platform_status"), "rejected_in_processing");
        const last = attempts.at(-1);
        // No attempt row: the send never left (no access token), and the reason starts with its class.
        const errorClass = last?.errorClass ?? errorClassIn(reason);
        if (!last && !errorClass) return claims("rejected");
        lost(reach("sent"), `rejected:${errorClass ?? "unclassified"}`);
        return;
      }
      case "unknown": {
        if (reason.startsWith("no final status"))
          return void lost(reach("platform_status"), "no_final_status");
        if (reason === "sending" && live) return void lost(reach("sent"), "send_in_flight");
        // Phase 11: an unanswered send stays unknown while it waits, or when a retry is refused.
        const stopped = /^unknown; retry (refused|withheld)/.exec(reason)?.[1];
        if (dead) lost(reach("sent"), withClass("dead_lettered", jobs));
        else if (stopped) lost(reach("sent"), `unknown_retry_${stopped}`);
        else lost(reach("sent"), "timeout_unknown");
        return;
      }
      case "pending": {
        const hop =
          reason === "processing" || reason === "too_recent_click"
            ? "platform_status"
            : reason === "sending" || attempts.length > 0
              ? "sent"
              : "conversion_events";
        if (dead) return void lost(reach(hop), withClass("dead_lettered", jobs));
        if (!live && !recent(status.updatedAt)) {
          noCause(reach(hop), `pending (${code(reason)}), but no queued job will move it`);
          return;
        }
        const waiting: Record<string, string> = {
          processing: "processing",
          too_recent_click: "waiting_too_recent_click",
          waiting_for_credentials: "waiting_for_credentials",
          click_too_recent: "waiting_click_too_recent",
          event_in_future: "waiting_event_in_future",
          recorded: "not_yet_processed",
          sending: "send_in_flight",
        };
        const named = waiting[reason];
        const errorClass = attempts.at(-1)?.errorClass ?? errorClassIn(reason);
        if (named) lost(reach(hop), named);
        else if (reason.startsWith("reopened:")) lost(reach(hop), "reopened");
        else if (errorClass) lost(reach(hop), `retrying:${errorClass}`);
        else lost(reach(hop), `pending:${code(reason)}`);
        return;
      }
      default:
        // A state a later phase added: it has a recorded value, so it is shown under its own name.
        lost(reach("sent"), `unrecognised_state:${code(status.state)}`);
    }
  }

  return { placements, unexplained };
}
