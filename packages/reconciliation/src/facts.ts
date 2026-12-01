import { CLICK_ID_NAMES, resolveClickIds } from "@repo/core";
import { OPPORTUNITY_EVENT_TYPES } from "@repo/crm-gohighlevel";
import type { Prisma, PrismaClient } from "@repo/db";
import {
  CONVERSION_QUEUES,
  CONVERSION_RECORD_QUEUE,
  CONVERSION_TRIGGERS,
  deadLetterQueueName,
  HUBSPOT_UPSERT_QUEUE,
} from "@repo/queue";
import { addDays } from "./dates.ts";

/**
 * Everything the reconciliation reads, loaded once. Read-only. No email, name or phone leaves this module:
 * a lead is an ID, and "the same person submitted before" is worked out here as a yes or no.
 */
export interface Scope {
  /** Only these sites' visits and leads. Absent with `portalIds` absent: the whole database. */
  siteIds?: string[];
  /** Only these HubSpot portals' changes and leads. */
  portalIds?: bigint[];
}

export interface SiteFact {
  id: string;
  key: string;
  vertical: string;
  sensitive: boolean;
}

export interface SessionFact {
  id: string;
  siteId: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  purged: boolean;
  hasClickId: boolean;
  hasLead: boolean;
}

export interface LeadFactRow {
  id: string;
  site: SiteFact | null;
  sessionId: string | null;
  source: "web_form" | "hubspot_direct";
  submittedAt: Date;
  /** When the ad click happened, where it is known; otherwise null (the submission date is used). */
  clickAt: Date | null;
  portalId: bigint | null;
  targetPortalId: bigint | null;
  contactId: bigint | null;
  purged: boolean;
  disposition: string | null;
  /** Another lead with this email already holds the portal's contact. */
  repeatSubmission: boolean;
  agentRuns: number;
}

export interface CrmChangeFact {
  id: bigint;
  portalId: bigint;
  objectType: "contact" | "deal";
  objectId: bigint;
  property: string;
  value: string;
  changeSource: string | null;
  sourceId: string | null;
  occurredAt: Date;
  /** Null for a deal change nothing has resolved to a contact. */
  leadId: string | null;
}

/** A Salesforce change that set a stage field, or a gap that may hide one. No field values but the stage. */
export interface SalesforceChangeFact {
  id: bigint;
  orgId: string;
  entityName: string;
  changeType: string;
  changedFields: string[];
  /** `Status` and `StageName` only. */
  fields: { Status?: string; StageName?: string };
  commitUser: string | null;
  changeOrigin: string | null;
  occurredAt: Date;
  leadId: string | null;
  /** What the recording worker made of it. */
  outcome: string | null;
  conversionEventId: string | null;
  /** Set on gap, overflow and wildcard rows. */
  rereadStatus: string | null;
}

/** A GoHighLevel opportunity event: it may have moved a stage. No names, no amount. */
export interface GoHighLevelChangeFact {
  id: bigint;
  eventType: string;
  pipelineId: string | null;
  pipelineStageId: string | null;
  status: string | null;
  occurredAt: Date;
  leadId: string | null;
  /** What the recording worker made of it. */
  outcome: string | null;
  conversionEventId: string | null;
}

/** A conversion and its ledger, without the JSON nothing here reads (it is most of the memory). */
const EVENT_ROWS = {
  omit: { routingDecision: true, crmClicks: true },
  include: {
    deliveryStatuses: true,
    deliveryAttempts: { orderBy: { id: "asc" } },
    deliveryChecks: { omit: { response: true }, orderBy: { id: "asc" } },
  },
} as const satisfies Prisma.ConversionEventDefaultArgs;

export type EventFact = Prisma.ConversionEventGetPayload<typeof EVENT_ROWS>;

export interface JobFact {
  queue: string;
  state: string;
  deadLetter: boolean;
  data: Record<string, unknown>;
  output: Record<string, unknown> | null;
}

export interface Facts {
  sessions: SessionFact[];
  leads: LeadFactRow[];
  changes: CrmChangeFact[];
  events: EventFact[];
  salesforce: SalesforceChangeFact[];
  gohighlevel: GoHighLevelChangeFact[];
  jobs: JobFact[];
  /** Counted by the database separately from the records above: the check that nothing was dropped. */
  counts: {
    sessions: number;
    leads: number;
    changes: number;
    salesforce: number;
    gohighlevel: number;
    events: number;
  };
  /** False when the database has no pg-boss tables: then no queued job can explain anything. */
  jobsAvailable: boolean;
}

export interface LoadOptions {
  /** Click dates, inclusive. */
  from: string;
  to: string;
  scope?: Scope;
  pgBossSchema?: string;
}

/** Values in one `IN` list. Postgres takes 32,767 parameters a statement; past that Prisma fails (P2029). */
export const IN_CHUNK = 5_000;

/** Run a query once per chunk of `values`, one after another, and join the rows. */
export async function inChunks<T, R>(
  values: readonly T[],
  read: (chunk: T[]) => Promise<R[]>,
  size = IN_CHUNK,
): Promise<R[]> {
  const rows: R[] = [];
  for (let i = 0; i < values.length; i += size) {
    for (const row of await read(values.slice(i, i + size))) rows.push(row);
  }
  return rows;
}

/** Of a platform's answer, only the count the status list shows is kept. */
function compact(event: EventFact): EventFact {
  for (const attempt of event.deliveryAttempts) {
    const received = (attempt.response as { events_received?: unknown } | null)?.events_received;
    attempt.response = typeof received === "number" ? { events_received: received } : null;
  }
  return event;
}

/** A click can precede its submission by Google's 90-day window. */
const CLICK_WINDOW_DAYS = 90;

function fbcTime(fbc: unknown): Date | null {
  const ms = Number(/^fb\.\d+\.(\d{12,14})\./.exec(typeof fbc === "string" ? fbc : "")?.[1]);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

const sessionHasClick = (session: Record<string, unknown>) =>
  CLICK_ID_NAMES.some((name) => Boolean(session[name]));

export async function loadFacts(prisma: PrismaClient, options: LoadOptions): Promise<Facts> {
  const { scope } = options;
  const scoped = Boolean(scope?.siteIds || scope?.portalIds);
  // One day of slack on each side covers every time zone.
  const start = new Date(`${addDays(options.from, -2)}T00:00:00Z`);
  const sessionEnd = new Date(`${addDays(options.to, 2)}T00:00:00Z`);
  const leadEnd = new Date(`${addDays(options.to, CLICK_WINDOW_DAYS + 2)}T00:00:00Z`);

  const sessionWhere: Prisma.AttributionSessionWhereInput = {
    firstSeenAt: { gte: start, lt: sessionEnd },
    ...(scoped ? { siteId: { in: scope?.siteIds ?? [] } } : {}),
  };
  const leadWhere: Prisma.LeadWhereInput = {
    submittedAt: { gte: start, lt: leadEnd },
    ...(scoped
      ? {
          OR: [
            { siteId: { in: scope?.siteIds ?? [] } },
            { hubspotPortalId: { in: scope?.portalIds ?? [] } },
            { hubspotTargetPortalId: { in: scope?.portalIds ?? [] } },
          ],
        }
      : {}),
  };

  const sessionRows = await prisma.attributionSession.findMany({
    where: sessionWhere,
    omit: { userAgent: true, referrer: true, landingUrl: true },
  });
  const submitted = await inChunks(
    sessionRows.map((s) => s.id),
    (ids) => prisma.lead.groupBy({ by: ["sessionId"], where: { sessionId: { in: ids } } }),
  );
  const withLead = new Set(submitted.map((row) => row.sessionId));

  const leadRows = await prisma.lead.findMany({
    where: leadWhere,
    include: { site: true, _count: { select: { agentRuns: true } } },
  });
  const leadSessions = await inChunks(
    leadRows.flatMap((l) => (l.sessionId ? [l.sessionId] : [])),
    (ids) =>
      prisma.attributionSession.findMany({
        where: { id: { in: ids } },
        omit: { userAgent: true, referrer: true, landingUrl: true },
      }),
  );
  const sessionById = new Map(leadSessions.map((s) => [s.id, s]));

  // Who holds a contact, by portal and email: the explanation for a repeat submission.
  const waiting = leadRows.filter(
    (l) => l.hubspotContactId === null && l.hubspotTargetPortalId !== null && l.email,
  );
  const holders = await inChunks(
    waiting.map((l) => l.email as string),
    (emails) =>
      prisma.lead.findMany({
        where: { email: { in: emails }, hubspotContactId: { not: null } },
        select: { email: true, hubspotPortalId: true },
      }),
  );
  const held = new Set(holders.map((h) => `${h.hubspotPortalId}|${h.email}`));

  const leads: LeadFactRow[] = leadRows.map((lead) => {
    const session = lead.sessionId ? sessionById.get(lead.sessionId) : undefined;
    const form = resolveClickIds((lead.submission ?? {}) as Record<string, string>);
    const sessionClick = session && sessionHasClick(session) ? session.firstSeenAt : null;
    const site = lead.site;
    return {
      id: lead.id,
      site: site
        ? { id: site.id, key: site.key, vertical: site.vertical, sensitive: site.sensitive }
        : null,
      sessionId: lead.sessionId,
      source: lead.source,
      submittedAt: lead.submittedAt,
      clickAt: sessionClick ?? fbcTime(form.fbc),
      portalId: lead.hubspotPortalId,
      targetPortalId: lead.hubspotTargetPortalId,
      contactId: lead.hubspotContactId,
      purged: lead.piiPurgedAt !== null,
      disposition: lead.triageDisposition,
      repeatSubmission:
        lead.hubspotContactId === null && held.has(`${lead.hubspotTargetPortalId}|${lead.email}`),
      agentRuns: lead._count.agentRuns,
    };
  });

  const leadIds = leads.map((l) => l.id);
  const events = await inChunks(leadIds, async (ids) =>
    (await prisma.conversionEvent.findMany({ where: { leadId: { in: ids } }, ...EVENT_ROWS })).map(
      compact,
    ),
  );
  // Oldest first, across the chunks.
  events.sort((a, b) => a.eventTime.getTime() - b.eventTime.getTime() || (a.id < b.id ? -1 : 1));

  const portalIds = scoped
    ? [
        ...new Set([
          ...(scope?.portalIds ?? []),
          ...leads.flatMap((l) => (l.portalId === null ? [] : [l.portalId])),
        ]),
      ]
    : undefined;
  const changeWhere: Prisma.CrmEventWhereInput = {
    occurredAt: { gte: start },
    ...(portalIds ? { portalId: { in: portalIds } } : {}),
    OR: Object.entries(CONVERSION_TRIGGERS).map(([subscriptionType, properties]) => ({
      subscriptionType,
      propertyName: { in: [...properties] },
    })),
  };
  const changeRows = await prisma.crmEvent.findMany({
    where: changeWhere,
    omit: { rawPayload: true },
    orderBy: { id: "asc" },
  });

  // As for HubSpot, only changes that set a stage; a gap says something changed, perhaps a stage. A change
  // of a lead outside the loaded ones is another day's record. An unlinked one has no scope to belong to.
  const salesforceWhere: Prisma.SalesforceChangeEventWhereInput = {
    commitTimestamp: { gte: start },
    AND: [
      {
        OR: [
          { rereadStatus: { not: null } },
          { entityName: "Lead", changeType: "CREATE" },
          { entityName: "Lead", changeType: "UPDATE", changedFields: { has: "Status" } },
          { entityName: "Opportunity", changeType: "CREATE" },
          { entityName: "Opportunity", changeType: "UPDATE", changedFields: { has: "StageName" } },
        ],
      },
      { OR: [{ lead: { is: leadWhere } }, ...(scoped ? [] : [{ leadId: null }])] },
    ],
  };
  const salesforceRows = await prisma.salesforceChangeEvent.findMany({
    where: salesforceWhere,
    orderBy: [{ commitTimestamp: "asc" }, { id: "asc" }],
  });
  const salesforce: SalesforceChangeFact[] = salesforceRows.map((row) => {
    const { Status, StageName } = row.fields as SalesforceChangeFact["fields"];
    return {
      id: row.id,
      orgId: row.orgId,
      entityName: row.entityName,
      changeType: row.changeType,
      changedFields: row.changedFields,
      fields: { Status, StageName },
      commitUser: row.commitUser,
      changeOrigin: row.changeOrigin,
      occurredAt: row.commitTimestamp,
      leadId: row.leadId,
      outcome: row.outcome,
      conversionEventId: row.conversionEventId,
      rereadStatus: row.rereadStatus,
    };
  });

  // Every opportunity event, as for the others: whether it set a stage is the mapping's question.
  const gohighlevelWhere: Prisma.GoHighLevelEventWhereInput = {
    occurredAt: { gte: start },
    eventType: { in: [...OPPORTUNITY_EVENT_TYPES] },
    OR: [{ lead: { is: leadWhere } }, ...(scoped ? [] : [{ leadId: null }])],
  };
  const gohighlevel: GoHighLevelChangeFact[] = await prisma.goHighLevelEvent.findMany({
    where: gohighlevelWhere,
    select: {
      id: true,
      eventType: true,
      pipelineId: true,
      pipelineStageId: true,
      status: true,
      occurredAt: true,
      leadId: true,
      outcome: true,
      conversionEventId: true,
    },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
  });

  const { jobs, available } = await loadJobs(prisma, {
    changeIds: salesforce.map((row) => row.id.toString()),
    ghlChangeIds: gohighlevel.map((row) => row.id.toString()),
    schema: options.pgBossSchema ?? "pgboss",
    portalIds: [...new Set(changeRows.map((c) => c.portalId.toString()))].concat(
      (portalIds ?? []).map(String),
    ),
    eventIds: events.map((e) => e.id),
    leadIds,
  });

  // A deal change names only the deal: its lead is known from the conversion it made, or the job's output.
  const leadByContact = new Map(
    leads.flatMap((l) =>
      l.portalId !== null && l.contactId !== null ? [[`${l.portalId}:${l.contactId}`, l.id]] : [],
    ),
  );
  const leadByChange = new Map(
    events.flatMap((e) => (e.crmEventId === null ? [] : [[e.crmEventId.toString(), e.leadId]])),
  );
  const leadByEvent = new Map(events.map((e) => [e.id, e.leadId]));
  for (const job of jobs) {
    const change = job.data.crmEventId;
    const made = job.output?.conversionEventId;
    if (typeof change !== "string" || typeof made !== "string" || leadByChange.has(change))
      continue;
    const lead = leadByEvent.get(made);
    if (lead) leadByChange.set(change, lead);
  }

  const linked: CrmChangeFact[] = changeRows.map((change) => {
    const objectType = change.subscriptionType.startsWith("deal.") ? "deal" : "contact";
    return {
      id: change.id,
      portalId: change.portalId,
      objectType,
      objectId: change.objectId,
      property: change.propertyName ?? "",
      value: change.propertyValue ?? "",
      changeSource: change.changeSource,
      sourceId: change.sourceId,
      occurredAt: change.occurredAt,
      leadId:
        change.leadId ??
        leadByChange.get(change.id.toString()) ??
        (objectType === "contact"
          ? (leadByContact.get(`${change.portalId}:${change.objectId}`) ?? null)
          : null),
    };
  });

  // A change made in range can belong to a lead from before it. That lead's click date is outside the range,
  // so the change is another day's record: leave it out instead of reporting it with nothing to explain it.
  const elsewhere = await changesOfOtherLeads(prisma, linked, jobs, new Set(leadIds));
  const changes = linked.filter((change) => !elsewhere.has(change.id));

  const counts = {
    sessions: await prisma.attributionSession.count({ where: sessionWhere }),
    leads: await prisma.lead.count({ where: leadWhere }),
    changes: (await prisma.crmEvent.count({ where: changeWhere })) - elsewhere.size,
    salesforce: await prisma.salesforceChangeEvent.count({ where: salesforceWhere }),
    gohighlevel: await prisma.goHighLevelEvent.count({ where: gohighlevelWhere }),
    events: await prisma.conversionEvent.count({ where: { lead: leadWhere } }),
  };

  return {
    sessions: sessionRows.map((s) => ({
      id: s.id,
      siteId: s.siteId,
      firstSeenAt: s.firstSeenAt,
      lastSeenAt: s.lastSeenAt,
      purged: s.piiPurgedAt !== null,
      hasClickId: sessionHasClick(s),
      hasLead: withLead.has(s.id),
    })),
    leads,
    changes,
    events,
    salesforce,
    gohighlevel,
    jobs,
    counts,
    jobsAvailable: available,
  };
}

/** The changes whose lead exists but isn't among the loaded ones. */
async function changesOfOtherLeads(
  prisma: PrismaClient,
  changes: readonly CrmChangeFact[],
  jobs: readonly JobFact[],
  loaded: ReadonlySet<string>,
): Promise<Set<bigint>> {
  const open = changes.filter((c) => c.leadId === null || !loaded.has(c.leadId));
  const found = new Set(open.filter((c) => c.leadId !== null).map((c) => c.id));
  const unlinked = open.filter((c) => c.leadId === null);
  if (unlinked.length === 0) return found;

  const contacts = await inChunks(
    unlinked.filter((c) => c.objectType === "contact").map((c) => c.objectId),
    (ids) =>
      prisma.lead.findMany({
        where: { hubspotContactId: { in: ids } },
        select: { hubspotPortalId: true, hubspotContactId: true },
      }),
  );
  const held = new Set(contacts.map((l) => `${l.hubspotPortalId}:${l.hubspotContactId}`));
  const made = new Map(
    jobs.flatMap((job) => {
      const change = job.data.crmEventId;
      const event = job.output?.conversionEventId;
      return typeof change === "string" && typeof event === "string" ? [[change, event]] : [];
    }),
  );
  const select = { id: true, crmEventId: true } as const;
  const events = [
    ...(await inChunks(
      unlinked.map((c) => c.id),
      (ids) => prisma.conversionEvent.findMany({ where: { crmEventId: { in: ids } }, select }),
    )),
    ...(await inChunks(
      unlinked.flatMap((c) => made.get(c.id.toString()) ?? []),
      (ids) => prisma.conversionEvent.findMany({ where: { id: { in: ids } }, select }),
    )),
  ];
  const byChange = new Set(events.map((e) => e.crmEventId));
  const byId = new Set(events.map((e) => e.id));
  for (const change of unlinked) {
    const job = made.get(change.id.toString());
    if (
      (change.objectType === "contact" && held.has(`${change.portalId}:${change.objectId}`)) ||
      byChange.has(change.id) ||
      (job && byId.has(job))
    ) {
      found.add(change.id);
    }
  }
  return found;
}

async function loadJobs(
  prisma: PrismaClient,
  input: {
    schema: string;
    portalIds: string[];
    eventIds: string[];
    leadIds: string[];
    /** Salesforce change rows. */
    changeIds: string[];
    /** GoHighLevel event rows. */
    ghlChangeIds: string[];
  },
): Promise<{ jobs: JobFact[]; available: boolean }> {
  const { schema } = input;
  // It goes into SQL text.
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new TypeError(`not a schema name: ${schema}`);
  const [found] = await prisma.$queryRawUnsafe<{ present: boolean }[]>(
    "SELECT to_regclass($1) IS NOT NULL AS present",
    `${schema}.job`,
  );
  if (!found?.present) return { jobs: [], available: false };
  const queues = [CONVERSION_RECORD_QUEUE, ...CONVERSION_QUEUES, HUBSPOT_UPSERT_QUEUE].flatMap(
    (q) => [q, deadLetterQueueName(q)],
  );
  const rows = await prisma.$queryRawUnsafe<
    { name: string; state: string; data: unknown; output: unknown }[]
  >(
    // Only the fields the rules read: a job's whole payload and output would be held for every job.
    `SELECT name, state::text AS state,
            jsonb_strip_nulls(jsonb_build_object(
              'crmEventId', data->'crmEventId', 'conversionEventId', data->'conversionEventId',
              'leadId', data->'leadId', 'changeId', data->'changeId',
              'ghlChangeId', data->'ghlChangeId')) AS data,
            jsonb_strip_nulls(jsonb_build_object(
              'outcome', output->'outcome', 'reason', output->'reason',
              'conversionEventId', output->'conversionEventId', 'errorClass', output->'errorClass')) AS output
       FROM ${schema}.job
      WHERE name = ANY($1::text[])
        AND (data->>'portalId' = ANY($2::text[])
          OR data->>'conversionEventId' = ANY($3::text[])
          OR data->>'leadId' = ANY($4::text[])
          OR data->>'changeId' = ANY($5::text[])
          OR data->>'ghlChangeId' = ANY($6::text[]))
      ORDER BY created_on, id`,
    queues,
    input.portalIds,
    input.eventIds,
    input.leadIds,
    input.changeIds,
    input.ghlChangeIds,
  );
  return {
    available: true,
    jobs: rows.map((row) => ({
      queue: row.name.replace(/-dlq$/, ""),
      state: row.state,
      deadLetter: row.name.endsWith("-dlq"),
      data: (row.data ?? {}) as Record<string, unknown>,
      output:
        row.output && typeof row.output === "object"
          ? (row.output as Record<string, unknown>)
          : null,
    })),
  };
}
