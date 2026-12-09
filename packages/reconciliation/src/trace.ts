import {
  AD_DESTINATIONS,
  type AdDestinationName,
  type ClickIdName,
  type ClickIds,
  type ConversionActionName,
  clickIdsFromUrl,
  hasReachedDestination,
  platformEventName,
  resolveClickIds,
  type SiteVertical,
} from "@repo/core";
import { mapGoHighLevelChange } from "@repo/crm-gohighlevel";
import { mapCrmChange } from "@repo/crm-hubspot";
import { mapSalesforceChange } from "@repo/crm-salesforce";
import type { PrismaClient } from "@repo/db";
import { createRng } from "@repo/synthetic";
import { type ClassifyOptions, classify } from "./classify.ts";
import { dateInZone } from "./dates.ts";
import {
  type EventFact,
  type Facts,
  type GoHighLevelChangeFact,
  type LeadFactRow,
  loadFacts,
  type SalesforceChangeFact,
  type Scope,
} from "./facts.ts";

/**
 * `pnpm ops trace` (PLAN Phase 13.3): take a stratified sample of records and walk each one through seven
 * handoffs, naming the first broken one. A check that can't be made says so (`not_checked`); it is never
 * counted as passed.
 */
export const CHECKS = [
  "click_captured",
  "kept_in_crm",
  "stage_met_filter",
  "action_name",
  "offline_timestamp",
  "consent",
  "appears_once",
] as const;
export type CheckName = (typeof CHECKS)[number];

export const CHECK_LABELS: Record<CheckName, string> = {
  click_captured: "Click ID captured",
  kept_in_crm: "Kept on the CRM record",
  stage_met_filter: "Stage met the filter",
  action_name: "Action name matches",
  offline_timestamp: "Time is when it happened",
  consent: "Consent met",
  appears_once: "Appears once",
};

export type Verdict = "pass" | "fail" | "not_checked";
export interface Check {
  verdict: Verdict;
  detail: string;
}

export const STRATA = ["accepted_recent", "accepted_old", "missing_recent", "missing_old"] as const;
export type Stratum = (typeof STRATA)[number];

/** A record younger than this many days is "recent". */
export const RECENT_DAYS = 7;

export interface TracedRecord {
  stratum: Stratum;
  /** A conversion event, or a CRM change that made none. */
  kind: "conversion" | "change_without_conversion";
  /** The event's ID; of a change, its row ID, written `sf:<id>` or `ghl:<id>` for another CRM's. */
  recordId: string;
  leadId: string | null;
  action: string;
  destination: AdDestinationName;
  clickDate: string;
  /** What the reconciliation says about this record, in its reason codes. */
  reconciliation: string;
  checks: Record<CheckName, Check>;
  /** The first handoff that failed, or null when none did. */
  firstBroken: CheckName | null;
}

/** The CRM's copy of a contact's click properties, by `portalId:contactId`. Null: not found. */
export type CrmReader = (portalId: bigint, contactId: bigint) => Promise<ClickIds | null>;

export interface TraceOptions {
  from: string;
  to: string;
  timeZone?: string;
  now?: Date;
  scope?: Scope;
  pgBossSchema?: string;
  showedStageIds?: ReadonlyMap<string, string>;
  salesforce?: ClassifyOptions["salesforce"];
  gohighlevel?: ClassifyOptions["gohighlevel"];
  /** `portalId` → the sales simulator's `sourceId`s. */
  simulatorSourceIds?: ReadonlyMap<string, readonly string[]>;
  sample: number;
  seed?: number;
  /** Absent: the CRM isn't read, and the check says so. */
  readCrm?: CrmReader;
  /** The ledger's hash of the Google action a name stands for. Absent: Google names aren't checked. */
  googleActionRef?: (name: string) => string | undefined;
}

const OWN: Record<AdDestinationName, readonly ClickIdName[]> = {
  google: ["gclid", "gbraid", "wbraid"],
  meta: ["fbc", "fbclid"],
  microsoft: ["msclkid"],
  tiktok: ["ttclid"],
};

/** Where each destination's redacted request keeps its rows, and what a row calls its name and time. */
const SENT: Record<
  AdDestinationName,
  { rows: string; name: string | null; time: (row: Record<string, unknown>) => number | undefined }
> = {
  google: { rows: "events", name: null, time: (row) => isoTime(row.eventTimestamp) },
  meta: { rows: "data", name: "event_name", time: (row) => unixTime(row.event_time) },
  microsoft: {
    rows: "OfflineConversions",
    name: "ConversionName",
    time: (row) => isoTime(row.ConversionTime),
  },
  tiktok: { rows: "data", name: "event", time: (row) => unixTime(row.event_time) },
};
const isoTime = (value: unknown) => (typeof value === "string" ? Date.parse(value) : undefined);
const unixTime = (value: unknown) => (typeof value === "number" ? value * 1000 : undefined);

const pass = (detail: string): Check => ({ verdict: "pass", detail });
const fail = (detail: string): Check => ({ verdict: "fail", detail });
const skip = (detail: string): Check => ({ verdict: "not_checked", detail });

type Candidate = Omit<TracedRecord, "checks" | "firstBroken">;

/** Take from each stratum in turn, in a seeded order, until the sample is full. */
export function stratified<T extends { stratum: Stratum }>(
  candidates: readonly T[],
  sample: number,
  seed: number,
): T[] {
  const rng = createRng(seed, "trace");
  const piles = STRATA.map((s) => rng.fork(s).shuffle(candidates.filter((c) => c.stratum === s)));
  const taken: T[] = [];
  while (taken.length < sample && piles.some((p) => p.length > 0)) {
    for (const pile of piles) {
      const next = pile.shift();
      if (next && taken.length < sample) taken.push(next);
    }
  }
  return taken;
}

function candidates(facts: Facts, options: TraceOptions & ClassifyOptions): Candidate[] {
  const result = classify(facts, options);
  const stopped = new Map<string, string>();
  for (const p of result.placements) {
    if (p.bucket === "passed") continue;
    stopped.set(`${p.hop}|${p.recordId}|${p.destination}`, `${p.hop}: ${p.bucket} ${p.reason}`);
  }
  for (const u of result.unexplained) {
    stopped.set(`${u.hop}|${u.recordId}|${u.destination}`, `${u.hop}: UNEXPLAINED ${u.why}`);
  }
  const why = (hops: readonly string[], id: string, destination: string) =>
    hops.map((h) => stopped.get(`${h}|${id}|${destination}`)).find(Boolean);
  const zone = options.timeZone;
  const age = (instant: Date) =>
    (options.now.getTime() - instant.getTime()) / 86_400_000 <= RECENT_DAYS ? "recent" : "old";
  const leads = new Map(facts.leads.map((l) => [l.id, l]));
  const inRange = (d: string) => d >= options.from && d <= options.to;

  const found: Candidate[] = [];
  for (const event of facts.events) {
    const lead = leads.get(event.leadId);
    const clickDate = dateInZone(
      event.clickAt ?? lead?.clickAt ?? lead?.submittedAt ?? event.eventTime,
      zone,
    );
    if (!inRange(clickDate)) continue;
    for (const destination of AD_DESTINATIONS) {
      const state = event.deliveryStatuses.find((s) => s.destination === destination)?.state;
      const accepted = state === "accepted" || state === "duplicate";
      found.push({
        stratum: `${accepted ? "accepted" : "missing"}_${age(event.eventTime)}`,
        kind: "conversion",
        recordId: event.id,
        leadId: event.leadId,
        action: event.action,
        destination,
        clickDate,
        reconciliation:
          why(["conversion_events", "sent", "platform_status"], event.id, destination) ?? "passed",
      });
    }
  }
  // Every CRM's changes, under the record IDs the reconciliation gives them.
  const changeById = new Map<string, { leadId: string | null; occurredAt: Date }>([
    ...facts.changes.map((c) => [c.id.toString(), c] as const),
    ...facts.salesforce.map((c) => [`sf:${c.id}`, c] as const),
    ...facts.gohighlevel.map((c) => [`ghl:${c.id}`, c] as const),
  ]);
  for (const p of [...result.placements, ...result.unexplained]) {
    if (p.hop !== "stage_events" || !inRange(p.clickDate)) continue;
    if ("bucket" in p && p.bucket === "passed") continue;
    const change = changeById.get(p.recordId);
    if (!change) continue;
    // A change that was never a sales stage isn't a missing conversion.
    if ("reason" in p && p.reason === "no_rule_for_change") continue;
    for (const destination of AD_DESTINATIONS) {
      found.push({
        stratum: `missing_${age(change.occurredAt)}`,
        kind: "change_without_conversion",
        recordId: p.recordId,
        leadId: change.leadId,
        action: "action" in p ? p.action : "all",
        destination,
        clickDate: p.clickDate,
        reconciliation: why(["stage_events"], p.recordId, "all") ?? "no conversion",
      });
    }
  }
  return found;
}

/** The Salesforce change behind a conversion HubSpot didn't make, or the one being traced. */
function salesforceChangeOf(
  facts: Facts,
  candidate: Candidate,
  event: EventFact | undefined,
): SalesforceChangeFact | undefined {
  if (!event) return facts.salesforce.find((c) => `sf:${c.id}` === candidate.recordId);
  if (event.crmEventId !== null) return undefined;
  // Later changes of the same stage point at the conversion too: the one at its time made it.
  const pointing = facts.salesforce.filter((c) => c.conversionEventId === event.id);
  return pointing.find((c) => c.occurredAt.getTime() === event.eventTime.getTime()) ?? pointing[0];
}

function salesforceStageCheck(
  change: SalesforceChangeFact,
  event: EventFact | undefined,
  lead: LeadFactRow | undefined,
  options: TraceOptions,
  reconciliation: string,
): Check {
  if (change.rereadStatus) return skip("a gap event: Salesforce didn't say what changed");
  if (!event) return fail(reconciliation);
  if (!options.salesforce) return skip("no Salesforce settings were given");
  const mapped = mapSalesforceChange(change, {
    vertical: (lead?.site?.vertical ?? "b2b_saas") as SiteVertical,
    config: options.salesforce,
  });
  const [field, value] =
    change.entityName === "Lead"
      ? ["Status", change.fields.Status]
      : ["StageName", change.fields.StageName];
  const from = `Salesforce ${change.entityName} ${field} = ${value ?? "(unset)"}`;
  return mapped.type === "conversion" &&
    mapped.action === event.action &&
    mapped.tier === event.tier
    ? pass(`${from}, by ${mapped.recordedBy}`)
    : fail(`today's rules don't make ${event.action} from ${from}`);
}

/** The GoHighLevel event behind a conversion, or the one being traced: as for Salesforce. */
function gohighlevelChangeOf(
  facts: Facts,
  candidate: Candidate,
  event: EventFact | undefined,
): GoHighLevelChangeFact | undefined {
  if (!event) return facts.gohighlevel.find((c) => `ghl:${c.id}` === candidate.recordId);
  if (event.crmEventId !== null) return undefined;
  const pointing = facts.gohighlevel.filter((c) => c.conversionEventId === event.id);
  return pointing.find((c) => c.occurredAt.getTime() === event.eventTime.getTime()) ?? pointing[0];
}

function gohighlevelStageCheck(
  change: GoHighLevelChangeFact,
  event: EventFact | undefined,
  lead: LeadFactRow | undefined,
  options: TraceOptions,
  reconciliation: string,
): Check {
  if (!event) return fail(reconciliation);
  if (!options.gohighlevel) return skip("no GoHighLevel settings were given");
  const mapped = mapGoHighLevelChange(change, {
    vertical: (lead?.site?.vertical ?? "b2b_saas") as SiteVertical,
    config: options.gohighlevel,
    // A change that made a conversion wasn't one of our own writes.
    ownWrite: false,
  });
  const won = change.status === "won" && change.eventType !== "OpportunityStageUpdate";
  const [field, value] = won ? ["status", change.status] : ["stage", change.pipelineStageId];
  const from = `GoHighLevel ${change.eventType} ${field} = ${value ?? "(unset)"}`;
  return mapped.type === "conversion" &&
    mapped.action === event.action &&
    mapped.tier === event.tier
    ? pass(`${from}, by ${mapped.recordedBy}`)
    : fail(`today's rules don't make ${event.action} from ${from}`);
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const firstOf = (value: unknown) => record(Array.isArray(value) ? value[0] : undefined);

async function check(
  prisma: PrismaClient,
  facts: Facts,
  options: TraceOptions,
  candidate: Candidate,
): Promise<Record<CheckName, Check>> {
  const { destination } = candidate;
  const event: EventFact | undefined =
    candidate.kind === "conversion"
      ? facts.events.find((e) => e.id === candidate.recordId)
      : undefined;
  const change = facts.changes.find((c) =>
    event ? c.id === event.crmEventId : c.id.toString() === candidate.recordId,
  );
  let salesforce = change ? undefined : salesforceChangeOf(facts, candidate, event);
  let gohighlevel = change ? undefined : gohighlevelChangeOf(facts, candidate, event);
  // Both CRMs can point at one conversion: the change at its time is the one that made it.
  if (event && salesforce && gohighlevel) {
    if (salesforce.occurredAt.getTime() === event.eventTime.getTime()) gohighlevel = undefined;
    else salesforce = undefined;
  }
  const lead: LeadFactRow | undefined = facts.leads.find((l) => l.id === candidate.leadId);
  const own = (ids: ClickIds) => OWN[destination].filter((name) => ids[name]);

  const stored = lead
    ? await prisma.lead.findUnique({
        where: { id: lead.id },
        select: { submission: true, email: true },
      })
    : null;
  const session = lead?.sessionId
    ? await prisma.attributionSession.findUnique({ where: { id: lead.sessionId } })
    : null;
  const crm =
    options.readCrm && lead?.portalId != null && lead.contactId != null
      ? await options.readCrm(lead.portalId, lead.contactId)
      : undefined;
  const sources: [string, ClickIds][] = [
    ["form", resolveClickIds((stored?.submission ?? {}) as Record<string, string>)],
    [
      "session",
      resolveClickIds({
        gclid: session?.gclid,
        gbraid: session?.gbraid,
        wbraid: session?.wbraid,
        fbclid: session?.fbclid,
        fbc: session?.fbc,
        msclkid: session?.msclkid,
        ttclid: session?.ttclid,
      }),
    ],
    ["landing URL", clickIdsFromUrl(session?.landingUrl)],
    ["CRM", crm ?? {}],
  ];
  const seenIn = sources.filter(([, ids]) => own(ids).length > 0).map(([name]) => name);
  const clickCaptured = !lead
    ? skip("no lead is linked to this record")
    : lead.purged
      ? skip("the lead's data was deleted")
      : seenIn.length > 0
        ? pass(`in: ${seenIn.join(", ")}`)
        : candidate.reconciliation.includes("click_ids_not_kept")
          ? skip("not kept: advertising was refused, or Global Privacy Control")
          : fail(
              `no ${destination} click ID in the form, session, landing URL${crm ? " or CRM" : ""}`,
            );

  const captured = resolveClickIds(...sources.filter(([n]) => n !== "CRM").map(([, ids]) => ids));
  const keptInCrm = !options.readCrm
    ? skip("the CRM was not read")
    : !lead || lead.contactId === null
      ? skip(
          salesforce
            ? "no HubSpot contact is linked, and Salesforce records aren't read"
            : gohighlevel
              ? "no HubSpot contact is linked, and GoHighLevel's click values aren't read"
              : "no CRM contact is linked",
        )
      : !crm
        ? fail("the CRM has no such contact")
        : own(captured).length === 0
          ? own(crm).length > 0
            ? pass("only the CRM holds it")
            : skip("there was no click ID to keep")
          : own(crm).length === 0
            ? fail("captured on the site but empty on the CRM record")
            : own(crm).some((n) => captured[n] && captured[n] !== crm[n])
              ? fail("the CRM value differs from the captured one (changed or cut)")
              : pass("same value on the CRM record");

  const website = event?.action === "lead" && event.recordedBy === "website";
  let stage: Check;
  if (website) stage = pass("the form submission itself");
  else if (salesforce) {
    stage = salesforceStageCheck(salesforce, event, lead, options, candidate.reconciliation);
  } else if (gohighlevel) {
    stage = gohighlevelStageCheck(gohighlevel, event, lead, options, candidate.reconciliation);
  } else if (!change) stage = skip("no CRM change is linked");
  else if (!event) stage = fail(candidate.reconciliation);
  else {
    const mapped = mapCrmChange(
      {
        objectType: change.objectType,
        propertyName: change.property,
        propertyValue: change.value,
        changeSource: change.changeSource,
        sourceId: change.sourceId,
      },
      {
        vertical: (lead?.site?.vertical ?? "b2b_saas") as SiteVertical,
        salesSimulatorSourceIds: options.simulatorSourceIds?.get(change.portalId.toString()) ?? [],
        showedStageId: options.showedStageIds?.get(change.portalId.toString()) ?? null,
        approvalRecorded: event.recordedBy === "agent_approved",
        simulatedTriage: event.recordedBy === "simulated_triage",
      },
    );
    stage =
      mapped.type === "conversion" && mapped.action === event.action && mapped.tier === event.tier
        ? pass(`${change.property} = ${change.value}, by ${mapped.recordedBy}`)
        : fail(
            `today's rules don't make ${event.action} from ${change.property} = ${change.value}`,
          );
  }

  const send = event?.deliveryAttempts
    .filter((a) => a.destination === destination && a.mode !== "validate_only")
    .at(-1);
  const request = record(send?.requestRedacted);
  const shape = SENT[destination];
  const sentEvent = firstOf(request[shape.rows]);
  let actionName: Check;
  if (!event || !send) actionName = skip("nothing was sent");
  else {
    const name = platformEventName(
      destination,
      event.action as ConversionActionName,
      lead?.site?.sensitive ?? false,
    );
    if (shape.name) {
      actionName =
        sentEvent[shape.name] === name
          ? pass(String(name))
          : fail(`sent ${String(sentEvent[shape.name])}, expected ${name}`);
    } else {
      const expected = options.googleActionRef?.(name);
      actionName = !expected
        ? skip("the ledger masks the Google action ID and no account setting was given")
        : request.destinationRef === expected
          ? pass(name)
          : fail(`the request went to a different conversion action than ${name}`);
    }
  }

  let timestamp: Check;
  if (!event) timestamp = skip("no conversion was recorded");
  else {
    const source = website ? lead?.submittedAt : (change ?? salesforce ?? gohighlevel)?.occurredAt;
    const sentAt = shape.time(sentEvent);
    const seconds = (ms: number) => Math.floor(ms / 1000);
    if (source && seconds(source.getTime()) !== seconds(event.eventTime.getTime())) {
      timestamp = fail("the conversion's time differs from the form or CRM change behind it");
    } else if (sentAt !== undefined && seconds(sentAt) !== seconds(event.eventTime.getTime())) {
      timestamp = fail("the time sent differs from the conversion's time");
    } else {
      timestamp = source
        ? pass(sentAt === undefined ? "recorded time matches; nothing sent" : "recorded and sent")
        : skip("the source record is not available");
    }
  }

  let consent: Check;
  if (!lead) consent = skip("no lead is linked to this record");
  else {
    const latest = await prisma.consentRecord.findFirst({
      where: {
        OR: [{ leadId: lead.id }, ...(lead.sessionId ? [{ sessionId: lead.sessionId }] : [])],
        recordedAt: { lte: send?.startedAt ?? options.now ?? new Date() },
      },
      orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
    });
    const value = latest?.adUserData ?? "no record";
    consent =
      value === "granted"
        ? pass(`ad_user_data granted${latest?.gpc ? ", with Global Privacy Control" : ""}`)
        : fail(`ad_user_data ${value}${send ? " when it was sent" : ""}`);
  }

  let once: Check;
  if (!event || !lead) once = skip("no conversion was recorded");
  else {
    // The same person can submit twice: one conversion per person, site and destination is what a platform
    // should see, counted as routing counts it (ADR 0005, R10).
    const others =
      stored?.email && lead.site
        ? await prisma.conversionEvent.findMany({
            where: {
              action: event.action,
              occurrenceKey: event.occurrenceKey,
              lead: { email: stored.email, siteId: lead.site.id },
            },
            select: { deliveryStatuses: { where: { destination } } },
          })
        : [];
    const twins = others.filter((o) => o.deliveryStatuses.some(hasReachedDestination)).length;
    const accepted = event.deliveryAttempts.filter(
      (a) => a.destination === destination && a.mode !== "validate_only" && a.status === "accepted",
    ).length;
    once =
      accepted > 1
        ? fail(`${accepted} accepted sends of one event`)
        : twins > 1
          ? fail(`${twins} conversions of this action for one person reach this destination`)
          : pass("one conversion, at most one accepted send");
  }

  return {
    click_captured: clickCaptured,
    kept_in_crm: keptInCrm,
    stage_met_filter: stage,
    action_name: actionName,
    offline_timestamp: timestamp,
    consent,
    appears_once: once,
  };
}

export async function trace(prisma: PrismaClient, options: TraceOptions) {
  const timeZone = options.timeZone ?? "UTC";
  const now = options.now ?? new Date();
  const facts = await loadFacts(prisma, { ...options });
  const all = candidates(facts, { ...options, timeZone, now });
  const picked = stratified(all, options.sample, options.seed ?? 1);
  const records: TracedRecord[] = [];
  for (const candidate of picked) {
    const checks = await check(prisma, facts, { ...options, now }, candidate);
    records.push({
      ...candidate,
      checks,
      firstBroken: CHECKS.find((name) => checks[name].verdict === "fail") ?? null,
    });
  }
  const population = Object.fromEntries(
    STRATA.map((s) => [s, all.filter((c) => c.stratum === s).length]),
  ) as Record<Stratum, number>;
  return { from: options.from, to: options.to, population, records };
}

export type Trace = Awaited<ReturnType<typeof trace>>;

const MARK: Record<Verdict, string> = { pass: "yes", fail: "**NO**", not_checked: "?" };

export function formatTrace(result: Trace): string {
  const head = ["#", "Group", "Record", "Action", "To", ...CHECKS.map((c) => CHECK_LABELS[c])];
  const rows = result.records.map((r, i) => [
    String(i + 1),
    r.stratum.replace("_", ", "),
    r.kind === "conversion" ? r.recordId.slice(0, 8) : `change ${r.recordId}`,
    r.action,
    r.destination,
    ...CHECKS.map((c) => MARK[r.checks[c].verdict]),
  ]);
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  return `${[
    `# Record trace, click dates ${result.from} to ${result.to}`,
    "",
    `Sampled ${result.records.length}. Available: ${STRATA.map((s) => `${s.replace("_", ", ")} ${result.population[s]}`).join("; ")}.`,
    "`?` means the check could not be made; it is not a pass.",
    "",
    line(head),
    line(head.map(() => "---")),
    ...rows.map(line),
    "",
    "## First broken handoff, per record",
    "",
    ...result.records.map((r, i) => {
      const broken = r.firstBroken
        ? `**${CHECK_LABELS[r.firstBroken]}**: ${r.checks[r.firstBroken].detail}`
        : "no check failed";
      return `${i + 1}. \`${r.recordId}\` (${r.destination}, click date ${r.clickDate}): ${broken}. Reconciliation: ${r.reconciliation}.`;
    }),
    "",
  ].join("\n")}`;
}
