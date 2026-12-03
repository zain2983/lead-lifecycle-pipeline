import { createHash, randomUUID } from "node:crypto";
import { cleanUrl, readAttribution } from "@repo/capture/attribution";
import { deterministicJobId } from "@repo/core";
import { CLOSED_WON_STAGE, HUBSPOT_API_VERSION, type HubSpotClient } from "@repo/crm-hubspot";
import type { PrismaClient, Site } from "@repo/db";
import { recordWebsiteLead } from "@repo/delivery";
import { identifiersFor } from "@repo/identity";
import {
  conversionJobKey,
  crmEventJobId,
  HUBSPOT_UPSERT_QUEUE,
  type PgBoss,
  prismaTxDb,
  routeCrmEvent,
} from "@repo/queue";
import { inZone } from "@repo/synthetic";
import { SHOWED_STAGE_ID, SIMULATOR_SOURCE_ID } from "../scenario/world.ts";
import { LOAD_PORTAL_ID } from "./env.ts";
import type { Plan, PlannedChange, PlannedVisit } from "./plan.ts";

/**
 * The intake side of a load run. As in scenario/world.ts, the browser, `/api/lead` and the webhook receiver
 * are simulated: this writes the rows and queues the jobs they would, in the same transactions, with the
 * real capture rules, `recordWebsiteLead` and `routeCrmEvent`. Everything after the queue is the real code.
 *
 * Click dates fall in the six days ending twelve hours ago: Meta takes events up to seven days old, and
 * Google's six hours after a click have passed.
 */
const DAY = 86_400_000;
export const WINDOW_DAYS = 6;
export const NEWEST_HOURS = 12;

export interface SeedDeps {
  prisma: PrismaClient;
  boss: PgBoss;
  seed: number;
  now: Date;
  /** Transactions in flight at once. */
  concurrency: number;
  progress?: (done: number, total: number) => void;
}

export async function makeSites(prisma: PrismaClient, seed: number) {
  const make = (key: string, vertical: "b2b_saas" | "rehab", sensitive: boolean) =>
    prisma.site.create({
      data: {
        key: `load-${seed}-${key}`,
        name: `Synthetic load ${key}`,
        domain: `load-${seed}-${key}.example.com`,
        vertical,
        timeZone: "Asia/Karachi",
        sensitive,
      },
    });
  return {
    saas: await make("saas", "b2b_saas", false),
    rehab: await make("rehab", "rehab", true),
  };
}

export const windowOf = (now: Date) => ({
  start: new Date(now.getTime() - WINDOW_DAYS * DAY),
  end: new Date(now.getTime() - NEWEST_HOURS * 3_600_000),
});

const visitTime = (visit: PlannedVisit, now: Date) => {
  const { start, end } = windowOf(now);
  return new Date(start.getTime() + visit.at * (end.getTime() - start.getTime()));
};

/** Run `work` over `items`, `width` at a time. */
export async function pooled<T>(
  items: readonly T[],
  width: number,
  work: (item: T) => Promise<void>,
  progress?: (done: number, total: number) => void,
): Promise<void> {
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < items.length) {
        await work(items[next++] as T);
        progress?.(++done, items.length);
      }
    }),
  );
}

export interface SeededLead {
  leadId: string;
  visit: PlannedVisit;
  submittedAt: Date;
}

/** Visits, sessions and forms. Returns the leads the sales team will work on. */
export async function seedLeads(
  deps: SeedDeps,
  plan: Plan,
  sites: { saas: Site; rehab: Site },
): Promise<{ leads: SeededLead[]; sessions: number; submissions: number }> {
  const { prisma, boss, seed, now } = deps;
  const leads: SeededLead[] = [];
  let sessions = 0;
  let submissions = 0;

  await pooled(
    plan.visits,
    deps.concurrency,
    async (visit) => {
      const site = visit.sensitive ? sites.rehab : sites.saas;
      const at = visitTime(visit, now);
      const click = `${seed}-${visit.n}`;
      const query = new URLSearchParams(
        visit.channel === "google"
          ? { gclid: `synthetic-gclid-${click}`, utm_source: "google", utm_medium: "cpc" }
          : visit.channel === "meta"
            ? {
                fbclid: `synthetic-fbclid-${click}`,
                utm_source: "facebook",
                utm_medium: "paid_social",
              }
            : {},
      ).toString();
      const url = `https://${site.domain}/lp${query ? `?${query}` : ""}`;
      const found = readAttribution(url);
      const granted = visit.consent === "granted";
      const fbc = found.fbclid ? `fb.1.${at.getTime()}.${found.fbclid}` : undefined;
      const fbp = `fb.1.${at.getTime()}.${1_000_000 + visit.n}`;
      const consent = {
        adStorage: visit.consent,
        analyticsStorage: visit.consent,
        adUserData: visit.consent,
        adPersonalization: visit.gpc ? ("denied" as const) : visit.consent,
        gpc: visit.gpc,
      };

      let sessionId: string | null = null;
      if (granted) {
        sessionId = randomUUID();
        const id = sessionId;
        // As /api/collect writes them: the visit and its banner answer.
        await prisma.$transaction([
          prisma.attributionSession.create({
            data: {
              id,
              siteId: site.id,
              firstSeenAt: at,
              lastSeenAt: at,
              landingUrl: cleanUrl(url) ?? null,
              gclid: found.gclid ?? null,
              fbclid: found.fbclid ?? null,
              fbc: fbc ?? null,
              fbp,
              utmSource: found.utm_source ?? null,
              utmMedium: found.utm_medium ?? null,
              userAgent: "Mozilla/5.0 (synthetic visitor)",
            },
          }),
          prisma.consentRecord.create({
            data: { sessionId: id, ...consent, source: "banner", recordedAt: at },
          }),
        ]);
        sessions++;
      }
      if (!visit.submits) return;

      const clicks = Object.fromEntries(
        Object.entries({
          gclid: found.gclid,
          fbclid: found.fbclid,
          fbc: found.fbclid ? fbc : undefined,
          fbp: granted ? fbp : undefined,
        }).filter((entry): entry is [string, string] => Boolean(entry[1])),
      );
      const email = `load${visit.n}.s${seed}@example.com`;
      const phone = `+1201555${String(100 + (visit.n % 100)).padStart(4, "0")}`;
      const submit = async (submittedAt: Date) => {
        const lead = await prisma.$transaction(
          async (tx) => {
            const lead = await tx.lead.create({
              data: {
                siteId: site.id,
                sessionId,
                source: "web_form",
                browserEventId: randomUUID(),
                email,
                firstName: "Synthetic",
                lastName: "Visitor",
                phone,
                submission: { ...clicks, pageUrl: cleanUrl(url) ?? url },
                submittedAt,
                submittedTimeZone: site.timeZone,
                submittedAtLocal: inZone(submittedAt, site.timeZone).local,
                hubspotTargetPortalId: visit.withPortal ? LOAD_PORTAL_ID : null,
                createdAt: submittedAt,
              },
            });
            await tx.consentRecord.create({
              data: {
                leadId: lead.id,
                sessionId,
                ...consent,
                source: "form",
                recordedAt: submittedAt,
              },
            });
            await tx.identifier.createMany({
              data: identifiersFor({ email, phone }).map((i) => ({ leadId: lead.id, ...i })),
              skipDuplicates: true,
            });
            await recordWebsiteLead({ tx, boss, lead, site, now: new Date() });
            if (visit.withPortal) {
              await boss.send(
                HUBSPOT_UPSERT_QUEUE,
                { leadId: lead.id, portalId: LOAD_PORTAL_ID.toString() },
                {
                  id: deterministicJobId(`${HUBSPOT_UPSERT_QUEUE}:${lead.id}`),
                  singletonKey: `lead:${lead.id}`,
                  db: prismaTxDb(tx),
                },
              );
            }
            return lead;
          },
          { timeout: 20_000, maxWait: 20_000 },
        );
        submissions++;
        return lead;
      };
      const submittedAt = new Date(at.getTime() + 4 * 60_000);
      const first = await submit(submittedAt);
      if (visit.repeats) await submit(new Date(submittedAt.getTime() + 30 * 60_000));
      if (visit.changes.length > 0) leads.push({ leadId: first.id, visit, submittedAt });
    },
    deps.progress,
  );
  return { leads, sessions, submissions };
}

/**
 * The sales team's work: each change is written to the mock HubSpot through the real client, then the
 * webhook that would follow is stored and its two conversion jobs queued. A lead whose contact was never
 * created (its upsert dead-lettered, or it belongs to an earlier lead) has no work done on it.
 */
export async function seedChanges(
  deps: SeedDeps & { hubspot: HubSpotClient },
  leads: readonly SeededLead[],
): Promise<{ changes: number; withoutContact: number }> {
  const { prisma, boss, hubspot, seed, now } = deps;
  let changes = 0;
  let withoutContact = 0;
  const contacts = new Map(
    (
      await prisma.lead.findMany({
        where: { hubspotContactId: { not: null } },
        select: { id: true, hubspotContactId: true },
      })
    ).map((l) => [l.id, String(l.hubspotContactId)]),
  );

  async function webhook(input: {
    objectType: "contact" | "deal";
    objectId: string;
    property: string;
    value: string;
    occurredAt: Date;
    number: string;
  }) {
    const subscriptionType = `${input.objectType}.propertyChange`;
    const dedupeKey = `v1:${createHash("sha256").update(`load:${seed}:${input.number}`).digest("hex")}`;
    const route = routeCrmEvent({
      portalId: Number(LOAD_PORTAL_ID),
      objectId: Number(input.objectId),
      subscriptionType,
      propertyName: input.property,
      changeSource: "INTEGRATION",
      occurredAt: input.occurredAt.getTime(),
    });
    await prisma.$transaction(
      async (tx) => {
        const event = await tx.crmEvent.create({
          data: {
            dedupeKey,
            portalId: LOAD_PORTAL_ID,
            subscriptionId: 1n,
            subscriptionType,
            objectId: BigInt(input.objectId),
            propertyName: input.property,
            propertyValue: input.value,
            eventId: BigInt(++changes),
            occurredAt: input.occurredAt,
            changeSource: "INTEGRATION",
            sourceId: SIMULATOR_SOURCE_ID,
            attemptNumber: 0,
            rawPayload: { simulated: true },
          },
        });
        if (route.action !== "enqueue_conversion") return;
        await boss.send(
          route.queue,
          {
            kind: "crm_change",
            crmEventId: event.id.toString(),
            dedupeKey,
            portalId: LOAD_PORTAL_ID.toString(),
            objectType: input.objectType,
            objectId: input.objectId,
            ...(input.objectType === "contact" ? { contactId: input.objectId } : {}),
            occurredAt: input.occurredAt.toISOString(),
          },
          {
            id: crmEventJobId(route.queue, dedupeKey),
            singletonKey: conversionJobKey(LOAD_PORTAL_ID, input.objectType, input.objectId),
            db: prismaTxDb(tx),
          },
        );
      },
      { timeout: 20_000, maxWait: 20_000 },
    );
  }

  const contactPath = (id: string) => `/crm/objects/${HUBSPOT_API_VERSION}/contacts/${id}`;
  async function apply(contactId: string, change: PlannedChange, at: Date, number: string) {
    if (change.kind === "deal") {
      const stage = change.value === "won" ? CLOSED_WON_STAGE : SHOWED_STAGE_ID;
      const deal = await hubspot.request<{ id: string }>({
        method: "POST",
        path: `/crm/objects/${HUBSPOT_API_VERSION}/0-3`,
        body: {
          // HubSpot's default deal pipeline, the only one the fake account has.
          properties: { amount: "2400", pipeline: "default", dealstage: stage },
          associations: [{ to: { id: contactId } }],
        },
      });
      await webhook({
        objectType: "deal",
        objectId: deal.body.id,
        property: "dealstage",
        value: stage,
        occurredAt: at,
        number,
      });
      return;
    }
    const property = change.kind === "disposition" ? "triage_disposition" : "lifecyclestage";
    const value =
      change.kind === "disposition"
        ? change.value
        : change.value === "mql"
          ? "marketingqualifiedlead"
          : "salesqualifiedlead";
    await hubspot.request({
      method: "PATCH",
      path: contactPath(contactId),
      body: {
        properties: {
          [property]: value,
          ...(change.kind === "disposition" ? { triage_source: "simulated_triage" } : {}),
        },
      },
    });
    // A nurture disposition makes no conversion webhook worth sending, as in the Phase 13 simulator.
    if (value === "nurture") return;
    await webhook({
      objectType: "contact",
      objectId: contactId,
      property,
      value,
      occurredAt: at,
      number,
    });
  }

  await pooled(
    leads,
    deps.concurrency,
    async ({ leadId, visit, submittedAt }) => {
      const contactId = contacts.get(leadId);
      if (!contactId) {
        withoutContact++;
        return;
      }
      for (const [i, change] of visit.changes.entries()) {
        const at = new Date(
          submittedAt.getTime() + change.at * (now.getTime() - submittedAt.getTime()),
        );
        if (change.kind === "disposition") {
          await prisma.lead.update({
            where: { id: leadId },
            data: {
              triageDisposition: change.value as "qualified" | "nurture" | "spam" | "duplicate",
              dispositionAt: at,
            },
          });
        }
        await apply(contactId, change, at, `${visit.n}:${i}`);
      }
    },
    deps.progress,
  );
  return { changes, withoutContact };
}
