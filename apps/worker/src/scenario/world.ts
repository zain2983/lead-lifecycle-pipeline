import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { cleanUrl, readAttribution } from "@repo/capture/attribution";
import { AD_DESTINATIONS, deterministicJobId, resolveClickIds } from "@repo/core";
import {
  ensureContactProperties,
  getConversionContact,
  HubSpotClient,
  upsertWebFormLead,
} from "@repo/crm-hubspot";
import { type FakeHubSpot, startFakeHubSpot } from "@repo/crm-hubspot/testing";
import type { PrismaClient, Site } from "@repo/db";
import {
  createConversionHandler,
  createRecordHandler,
  type DeliveryDeps,
  type FollowUp,
  QUEUE_OF,
  recordWebsiteLead,
} from "@repo/delivery";
import { createDataManagerClient, refreshTokenSource } from "@repo/dest-google-datamanager";
import { startFakeDataManager } from "@repo/dest-google-datamanager/testing";
import { createMetaClient } from "@repo/dest-meta-capi";
import { startFakeMeta } from "@repo/dest-meta-capi/testing";
import { createMicrosoftAdsClient, microsoftTokenSource } from "@repo/dest-microsoft-ads";
import { startFakeMicrosoft } from "@repo/dest-microsoft-ads/testing";
import { createTikTokClient } from "@repo/dest-tiktok-events";
import { startFakeTikTok } from "@repo/dest-tiktok-events/testing";
import { identifiersFor } from "@repo/identity";
import {
  APP_QUEUES,
  CONVERSION_QUEUES,
  CONVERSION_RECORD_QUEUE,
  conversionJobKey,
  crmEventJobId,
  ensureQueues,
  failureOutput,
  HUBSPOT_UPSERT_QUEUE,
  type Job,
  type PgBoss,
  prismaTxDb,
  queueDefinitions,
  routeCrmEvent,
} from "@repo/queue";
import { createIsolatedSchema, immediateRetries } from "@repo/queue/testing";
import { createRng, inZone, type Rng } from "@repo/synthetic";

/**
 * A simulated stretch of traffic on two made-up sites, run through the real pipeline code (capture rules, the
 * lead's rows, the HubSpot upsert, the conversion handlers, routing, the ledger and pg-boss) against
 * **in-process fakes** of HubSpot, Meta and Google (and of Microsoft and TikTok with `moreDestinations`).
 * Real local Postgres; nothing leaves the machine, and
 * nothing a fake answers is a platform response. Used by the seeded-month check, the incident drill and
 * `pnpm scenario random`.
 *
 * What is simulated rather than reused: the browser and the web form handler (this builds the rows
 * `/api/lead` writes), the webhook receiver (this stores the CRM event and queues the jobs), and the clock.
 */

/** The broken installs of PLAN Phase 9.5, as they show up in the data. */
export const FAULTS = [
  "redirect",
  "late-tracking",
  "custom-fetch",
  "second-domain",
  "consent",
  "gpc",
  "pixel",
] as const;
export type Fault = (typeof FAULTS)[number];

export const SIMULATOR_SOURCE_ID = "5000001";
export const SHOWED_STAGE_ID = "900123";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface WorldOptions {
  prisma: PrismaClient;
  /** The session connection pg-boss uses (`DIRECT_URL`). */
  connectionString: string;
  seed: number;
  /** Midnight UTC of the first simulated day. */
  firstDay: Date;
  /**
   * Configure Microsoft and TikTok too, and send some of the traffic from their ads. Off (the default), the
   * simulated traffic is Google's and Meta's only and the other two aren't configured.
   */
  moreDestinations?: boolean;
  /** Set up GoHighLevel as a second source. The world itself sends it nothing: a test delivers the webhooks. */
  gohighlevel?: DeliveryDeps["gohighlevel"];
}

type Channel = "google" | "meta" | "microsoft" | "tiktok" | "none";

/** Which ad brought a visitor, from one draw in [0, 1). */
function channelOf(draw: number, more: boolean): Channel {
  const shares: [Channel, number][] = more
    ? [
        ["google", 0.3],
        ["meta", 0.5],
        ["microsoft", 0.7],
        ["tiktok", 0.9],
      ]
    : [
        ["google", 0.5],
        ["meta", 0.85],
      ];
  return shares.find(([, upTo]) => draw < upTo)?.[0] ?? "none";
}

export interface DayOptions {
  /** The broken install in place on this day, if any. */
  fault?: Fault | null;
  visitors?: number;
  /** Rejections, timeouts and processing errors from the fake platforms. */
  platformTrouble?: boolean;
}

interface Visit {
  at: Date;
  site: Site;
  channel: Channel;
  consent: "granted" | "denied" | "unspecified";
  gpc: boolean;
  submits: boolean;
}

interface Planned {
  day: number;
  run: () => Promise<void>;
}

export async function startWorld(options: WorldOptions) {
  const { prisma, firstDay } = options;
  const tag = `drill-${randomBytes(4).toString("hex")}`;
  const portalId = BigInt(900_000_000_000 + randomInt(1_000_000_000));
  const rng = createRng(options.seed, "world");
  const clock = { now: new Date(firstDay) };
  const now = () => new Date(clock.now);

  const schema = await createIsolatedSchema(options.connectionString);
  const boss: PgBoss = schema.boss();
  await boss.start();
  await ensureQueues(boss, queueDefinitions(immediateRetries(APP_QUEUES)));

  // Neither the fake nor the client limits the rate: a simulated month would otherwise wait in real time.
  const rateLimit = { maxRequests: 1_000_000, windowMs: 1 };
  const hubspot: FakeHubSpot = await startFakeHubSpot({ token: "fake-hubspot", now, rateLimit });
  const hubspotClient = new HubSpotClient({
    token: "fake-hubspot",
    baseUrl: hubspot.url,
    maxRetries: 0,
    rateLimit,
  });
  await ensureContactProperties(hubspotClient);
  const meta = await startFakeMeta({ datasetId: "100000000000001", accessToken: "fake", now });
  const google = await startFakeDataManager();
  const more = options.moreDestinations ?? false;
  const microsoftAccount = {
    customerId: "3333333333",
    customerAccountId: "4444444444",
    developerToken: "fake-developer-token",
  };
  const tiktokPixel = { pixelCode: "FAKEPIXEL1", accessToken: "fake-tiktok-token" };
  const microsoft = more ? await startFakeMicrosoft(microsoftAccount) : undefined;
  const tiktok = more ? await startFakeTikTok(tiktokPixel) : undefined;

  const makeSite = (key: string, vertical: "b2b_saas" | "rehab", sensitive: boolean) =>
    prisma.site.create({
      data: {
        key: `${tag}-${key}`,
        name: `Synthetic ${key} (${tag})`,
        domain: `${tag}-${key}.example.com`,
        vertical,
        timeZone: "Asia/Karachi",
        sensitive,
        // As the demo rehab site: its click-ID-only imports are on (ADR 0005, R6).
        routingConfig: sensitive
          ? {
              sensitiveGoogleOffline: "click_id_only",
              ...(more ? { sensitiveMicrosoftOffline: "click_id_only" } : {}),
            }
          : {},
      },
    });
  const saas = await makeSite("saas", "b2b_saas", false);
  const rehab = await makeSite("rehab", "rehab", true);

  const actionIds = new Map(
    [
      "lead",
      "mql",
      "sql_accepted",
      "showed",
      "closed_won",
      "stage_1",
      "stage_2",
      "stage_3",
      "stage_4",
      "stage_5",
    ].map((name, i) => [`synthetic_${name}`, String(100 + i)]),
  );
  const followUps: FollowUp[] = [];
  const deps: DeliveryDeps = {
    prisma,
    clientFor: () => hubspotClient,
    mappingFor: () => ({
      salesSimulatorSourceIds: [SIMULATOR_SOURCE_ID],
      showedStageId: SHOWED_STAGE_ID,
    }),
    google: {
      loginAccountId: "1111111111",
      operatingAccountId: "2222222222",
      conversionActionIds: actionIds,
      client: createDataManagerClient({
        baseUrl: google.url,
        timeoutMs: 250,
        now,
        tokens: refreshTokenSource({
          clientId: "id",
          clientSecret: "secret",
          refreshToken: google.refreshToken,
          tokenUrl: google.tokenUrl,
        }),
      }),
    },
    meta: {
      client: createMetaClient({
        datasetId: "100000000000001",
        accessToken: "fake",
        testEventCode: "TEST1",
        baseUrl: meta.url,
        timeoutMs: 250,
      }),
    },
    ...(microsoft
      ? {
          microsoft: {
            customerAccountId: microsoftAccount.customerAccountId,
            client: createMicrosoftAdsClient({
              ...microsoftAccount,
              baseUrl: microsoft.url,
              timeoutMs: 250,
              tokens: microsoftTokenSource({
                clientId: "id",
                clientSecret: "secret",
                refreshToken: microsoft.refreshToken,
                tokenUrl: microsoft.tokenUrl,
              }),
            }),
          },
        }
      : {}),
    ...(tiktok
      ? {
          tiktok: {
            client: createTikTokClient({
              ...tiktokPixel,
              testEventCode: "TEST1",
              baseUrl: tiktok.url,
              timeoutMs: 250,
            }),
          },
        }
      : {}),
    gohighlevel: options.gohighlevel,
    // pg-boss only knows the real clock, so a follow-up is stored as a job that isn't due for a day, and
    // released when the simulated clock reaches its time. The database shows it waiting all along.
    schedule: async (followUp) => {
      // Due now (a fan-out's sends): it runs in this drain.
      if (followUp.startAfter <= clock.now) return sendFollowUp(followUp, new Date(0));
      if (followUps.some((f) => f.id === followUp.id)) return;
      followUps.push(followUp);
      await sendFollowUp(followUp, new Date(Date.now() + DAY));
    },
    now,
    log: () => {},
  };

  /** Jobs about these leads or conversions fail every time, so pg-boss dead-letters them. */
  const failing = new Set<string>();
  const breaking = { upsert: false, delivery: false };
  const failOn = (job: Job<unknown>) => {
    const data = job.data as { leadId?: string; conversionEventId?: string };
    if (failing.has(data.leadId ?? "") || failing.has(data.conversionEventId ?? "")) {
      throw new Error("synthetic failure injected by the simulator");
    }
  };
  const handlers: Record<string, (job: Job<unknown>) => Promise<unknown>> = {
    // Not `failOn`: the failure injected about a conversion is in its delivery.
    [CONVERSION_RECORD_QUEUE]: createRecordHandler(deps),
    [HUBSPOT_UPSERT_QUEUE]: async (job) => {
      failOn(job);
      return upsertWebFormLead(
        { prisma, clientFor: () => hubspotClient },
        (job.data as { leadId: string }).leadId,
      );
    },
    ...Object.fromEntries(
      AD_DESTINATIONS.map((destination) => [
        QUEUE_OF[destination],
        async (job: Job<unknown>) => {
          failOn(job);
          return createConversionHandler(destination, deps)(job);
        },
      ]),
    ),
  };

  /** Work every queued job that is ready, as the worker would. Returns how many ran. */
  async function drain(): Promise<number> {
    let ran = 0;
    for (;;) {
      let found = 0;
      // The upsert first: a stage change can't come before the contact exists.
      const order = [HUBSPOT_UPSERT_QUEUE, CONVERSION_RECORD_QUEUE, ...CONVERSION_QUEUES];
      for (const queue of order) {
        const jobs = await boss.fetch<unknown>(queue, { batchSize: 20 });
        for (const job of jobs) {
          found++;
          try {
            const output = await handlers[queue]?.(job as Job<unknown>);
            await boss.complete(queue, job.id, output as object);
          } catch (error) {
            // The same record of a failure the real worker leaves (queue/settle.ts).
            await boss.fail(queue, job.id, failureOutput(error));
          }
        }
      }
      ran += found;
      if (found === 0) return ran;
    }
  }

  const sendFollowUp = async (followUp: FollowUp, startAfter: Date) => {
    const { queue, data, id, singletonKey } = followUp;
    await boss.send(queue, data, { id, singletonKey, startAfter });
  };

  /** Release the follow-ups the simulated clock has reached, and work them. */
  async function advance(to: Date): Promise<void> {
    for (;;) {
      followUps.sort((a, b) => a.startAfter.getTime() - b.startAfter.getTime());
      const next = followUps[0];
      if (!next || next.startAfter > to) break;
      followUps.shift();
      if (next.startAfter > clock.now) clock.now = new Date(next.startAfter);
      await boss.deleteJob(next.queue, next.id);
      await sendFollowUp(next, new Date(0));
      await drain();
    }
    clock.now = new Date(to);
  }

  const accessLog: string[] = [];
  const log = (at: Date, site: Site, line: string) =>
    accessLog.push(`${at.toISOString()} ${site.domain} ${line}`);
  const planned: Planned[] = [];
  let visitors = 0;
  let crmEvents = 0;
  let day = 0;
  const injected = {
    visitors: 0,
    leads: 0,
    repeats: 0,
    noPortal: 0,
    upsertFailures: 0,
    deliveryFailures: 0,
  };

  /** What the intake does with a webhook: store the CRM event and queue the conversion jobs. */
  async function crmChange(input: {
    objectType: "contact" | "deal";
    objectId: string;
    property: string;
    value: string;
    source?: string;
    sourceId?: string;
  }) {
    const occurredAt = now();
    const subscriptionType = `${input.objectType}.propertyChange`;
    const source = input.source ?? "INTEGRATION";
    const event = await prisma.crmEvent.create({
      data: {
        dedupeKey: `v1:${createHash("sha256").update(`${tag}:${++crmEvents}`).digest("hex")}`,
        portalId,
        subscriptionId: 1n,
        subscriptionType,
        objectId: BigInt(input.objectId),
        propertyName: input.property,
        propertyValue: input.value,
        eventId: BigInt(crmEvents),
        occurredAt,
        changeSource: source,
        sourceId: input.sourceId ?? SIMULATOR_SOURCE_ID,
        attemptNumber: 0,
        rawPayload: { simulated: true },
      },
    });
    const route = routeCrmEvent({
      portalId: Number(portalId),
      objectId: Number(input.objectId),
      subscriptionType,
      propertyName: input.property,
      changeSource: source,
      occurredAt: occurredAt.getTime(),
    });
    if (route.action !== "enqueue_conversion") return;
    await boss.send(
      route.queue,
      {
        kind: "crm_change",
        crmEventId: event.id.toString(),
        dedupeKey: event.dedupeKey,
        portalId: portalId.toString(),
        objectType: input.objectType,
        objectId: input.objectId,
        ...(input.objectType === "contact" ? { contactId: input.objectId } : {}),
        occurredAt: occurredAt.toISOString(),
      },
      {
        id: crmEventJobId(route.queue, event.dedupeKey),
        singletonKey: conversionJobKey(portalId, input.objectType, input.objectId),
      },
    );
  }

  const plan = (afterDays: number, run: () => Promise<void>) =>
    planned.push({ day: day + afterDays, run });

  /** The sales team's later work on one contact. */
  function planSalesWork(leadId: string, r: Rng) {
    const contact = async () => {
      const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
      return lead.hubspotContactId?.toString() ?? null;
    };
    const change = (
      afterDays: number,
      property: string,
      value: string,
      over: { source?: string; sourceId?: string } = {},
    ) =>
      plan(afterDays, async () => {
        const id = await contact();
        if (id) await crmChange({ objectType: "contact", objectId: id, property, value, ...over });
      });
    const dealChange = (afterDays: number, value: string, contacts: "one" | "two" = "one") =>
      plan(afterDays, async () => {
        const id = await contact();
        if (!id) return;
        const dealId = hubspot.mutate.addDeal(
          { amount: "2400", dealstage: value },
          contacts === "one" ? [id] : [id, String(Number(id) + 1)],
        );
        await crmChange({ objectType: "deal", objectId: dealId, property: "dealstage", value });
      });

    const outcome = r.next();
    if (outcome < 0.12) return; // Nothing yet: still pending.
    const disposition =
      outcome < 0.62
        ? "qualified"
        : outcome < 0.8
          ? "nurture"
          : outcome < 0.9
            ? "spam"
            : "duplicate";
    plan(0, async () => {
      await prisma.lead.update({
        where: { id: leadId },
        data: { triageDisposition: disposition, dispositionAt: now() },
      });
      const id = await contact();
      if (!id) return;
      hubspot.mutate.contact(
        (await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).email as string,
        { triage_disposition: disposition, triage_source: "simulated_triage" },
      );
      if (disposition === "nurture") return;
      await crmChange({
        objectType: "contact",
        objectId: id,
        property: "triage_disposition",
        value: disposition,
      });
    });
    if (disposition !== "qualified") return;
    if (r.chance(0.1)) change(1, "lifecyclestage", "lead");
    // The same stage a second time: counted once.
    if (r.chance(0.12)) change(2, "lifecyclestage", "marketingqualifiedlead");
    if (!r.chance(0.65)) return;
    const sqlDay = r.int(1, 3);
    // Written by some other integration: not a sales outcome.
    const stranger = r.chance(0.08) ? { sourceId: "7777777" } : {};
    change(sqlDay, "lifecyclestage", "salesqualifiedlead", stranger);
    if (!r.chance(0.7)) return;
    const showedDay = sqlDay + r.int(2, 5);
    dealChange(showedDay, SHOWED_STAGE_ID, r.chance(0.08) ? "two" : "one");
    if (r.chance(0.4)) dealChange(showedDay + r.int(2, 8), "closedwon");
  }

  async function submitLead(input: {
    site: Site;
    visit: Visit;
    email: string;
    sessionId: string | null;
    submission: Record<string, string>;
    consent: { ads: Visit["consent"]; gpc: boolean };
    withPortal: boolean;
  }) {
    const { site, email, sessionId } = input;
    const at = new Date(clock.now);
    const browserEventId = randomUUID();
    const phone = `+1201555${String(100 + (visitors % 100)).padStart(4, "0")}`;
    const stored = await prisma.$transaction(async (tx) => {
      const lead = await tx.lead.create({
        data: {
          siteId: site.id,
          sessionId,
          source: "web_form",
          browserEventId,
          email,
          firstName: "Synthetic",
          lastName: "Visitor",
          phone,
          submission: input.submission,
          submittedAt: at,
          submittedTimeZone: site.timeZone,
          submittedAtLocal: inZone(at, site.timeZone).local,
          hubspotTargetPortalId: input.withPortal ? portalId : null,
          createdAt: at,
        },
      });
      await tx.consentRecord.create({
        data: {
          leadId: lead.id,
          sessionId,
          adStorage: input.consent.ads,
          analyticsStorage: input.consent.ads,
          adUserData: input.consent.ads,
          adPersonalization: input.consent.gpc ? "denied" : input.consent.ads,
          gpc: input.consent.gpc,
          source: "form",
          recordedAt: at,
        },
      });
      await tx.identifier.createMany({
        data: identifiersFor({ email, phone }).map((i) => ({ leadId: lead.id, ...i })),
        skipDuplicates: true,
      });
      await recordWebsiteLead({ tx, boss, lead, site, now: at });
      if (input.withPortal) {
        await boss.send(
          HUBSPOT_UPSERT_QUEUE,
          { leadId: lead.id, portalId: portalId.toString() },
          {
            id: deterministicJobId(`${HUBSPOT_UPSERT_QUEUE}:${lead.id}`),
            singletonKey: `lead:${lead.id}`,
            db: prismaTxDb(tx),
          },
        );
      }
      if (breaking.upsert && input.withPortal) {
        breaking.upsert = false;
        failing.add(lead.id);
        injected.upsertFailures++;
      } else if (breaking.delivery) {
        breaking.delivery = false;
        const event = await tx.conversionEvent.findFirstOrThrow({ where: { leadId: lead.id } });
        failing.add(event.id);
        injected.deliveryFailures++;
      }
      return lead;
    });
    return stored;
  }

  /** One visit: the ad URL, what capture saw of it, the session, and maybe the form. */
  async function visit(v: Visit, fault: Fault | null, r: Rng) {
    const n = ++visitors;
    injected.visitors++;
    const { site } = v;
    const click = `${tag}-${n}`;
    const query = new URLSearchParams(
      v.channel === "google"
        ? { gclid: `synthetic-gclid-${click}`, utm_source: "google", utm_medium: "cpc" }
        : v.channel === "meta"
          ? {
              fbclid: `synthetic-fbclid-${click}`,
              utm_source: "facebook",
              utm_medium: "paid_social",
            }
          : v.channel === "microsoft"
            ? { msclkid: `synthetic-msclkid-${click}`, utm_source: "bing", utm_medium: "cpc" }
            : v.channel === "tiktok"
              ? {
                  ttclid: `synthetic-ttclid-${click}`,
                  utm_source: "tiktok",
                  utm_medium: "paid_social",
                }
              : {},
    ).toString();
    const origin = `https://${site.domain}`;

    // The redirect between the ad and the landing page.
    const landing =
      fault === "redirect" ? `${origin}/lp` : `${origin}/lp${query ? `?${query}` : ""}`;
    log(
      v.at,
      site,
      `GET /go${query ? `?${query}` : ""} 307 location=${landing.slice(origin.length)}`,
    );
    log(v.at, site, `GET ${landing.slice(origin.length)} 200${v.gpc ? " sec-gpc=1" : ""}`);
    // What the tracking script read. A late start sees only the address the router left.
    const seen = fault === "late-tracking" ? `${origin}/lp/start` : landing;
    const found = readAttribution(seen);
    const unwired = fault === "consent";
    if (v.consent !== "unspecified") log(v.at, site, `banner answer=${v.consent}`);
    const ads: Visit["consent"] = unwired ? "unspecified" : v.consent;
    const gpc = fault === "gpc" ? false : v.gpc;
    const granted = ads === "granted";
    const fbc = found.fbclid ? `fb.1.${v.at.getTime()}.${found.fbclid}` : undefined;
    const fbp = `fb.1.${v.at.getTime()}.${1_000_000 + n}`;

    let sessionId: string | null = null;
    if (granted) {
      sessionId = randomUUID();
      await prisma.attributionSession.create({
        data: {
          id: sessionId,
          siteId: site.id,
          firstSeenAt: v.at,
          lastSeenAt: v.at,
          landingUrl: cleanUrl(seen) ?? null,
          gclid: found.gclid ?? null,
          fbclid: found.fbclid ?? null,
          msclkid: found.msclkid ?? null,
          ttclid: found.ttclid ?? null,
          fbc: fbc ?? null,
          fbp,
          utmSource: found.utm_source ?? null,
          utmMedium: found.utm_medium ?? null,
          userAgent: "Mozilla/5.0 (synthetic visitor)",
        },
      });
      log(
        v.at,
        site,
        `POST /api/collect 200 session=${sessionId.slice(0, 8)} path=${new URL(seen).pathname}`,
      );
    }
    if (!v.submits) return;
    clock.now = new Date(v.at.getTime() + 4 * 60_000);

    // The second domain: the booking page gets the click only if the link carries it.
    let pageUrl = seen;
    let formSession = sessionId;
    let carried = found;
    if (r.chance(0.3)) {
      const decorated = fault !== "second-domain";
      const book = `https://book-${site.domain}/book${decorated && query ? `?${query}` : ""}`;
      log(clock.now, site, `link to book-${site.domain} clicked`);
      log(clock.now, site, `GET ${book.slice(8)} 200`);
      pageUrl = book;
      if (!decorated) {
        carried = {};
        formSession = granted ? randomUUID() : null;
        if (formSession) {
          await prisma.attributionSession.create({
            data: {
              id: formSession,
              siteId: site.id,
              firstSeenAt: clock.now,
              lastSeenAt: clock.now,
              landingUrl: book,
              fbp,
              userAgent: "Mozilla/5.0 (synthetic visitor)",
            },
          });
        }
      }
    }
    if (fault === "pixel" && r.chance(0.6)) {
      log(clock.now, site, "POST /scenarios/pixel-stub blocked (blockedbyclient)");
      return;
    }
    const visibleOnly = fault === "custom-fetch";
    const clicks = visibleOnly
      ? {}
      : Object.fromEntries(
          Object.entries({
            gclid: carried.gclid,
            fbclid: carried.fbclid,
            fbc: carried.fbclid ? fbc : undefined,
            fbp: granted ? fbp : undefined,
            msclkid: carried.msclkid,
            ttclid: carried.ttclid,
          }).filter((entry): entry is [string, string] => Boolean(entry[1])),
        );
    if (visibleOnly) formSession = null;
    const submission = {
      ...clicks,
      pageUrl: cleanUrl(pageUrl) ?? pageUrl,
    };
    const email = `visitor${n}.${tag}@example.com`;
    const consent = { ads: visibleOnly ? ("unspecified" as const) : ads, gpc };
    const withPortal = !r.chance(0.03);
    const fields = visibleOnly ? "email,first_name" : Object.keys(clicks).join(",") || "none";
    const lead = await submitLead({
      site,
      visit: v,
      email,
      sessionId: formSession,
      submission,
      consent,
      withPortal,
    });
    injected.leads++;
    log(
      clock.now,
      site,
      `POST /api/lead 201 event=${lead.browserEventId?.slice(0, 8)} tracking_fields=${fields}`,
    );
    if (!withPortal) injected.noPortal++;
    else planSalesWork(lead.id, r.fork("sales"));

    if (withPortal && r.chance(0.07)) {
      // The same person sends the form again.
      await drain();
      clock.now = new Date(clock.now.getTime() + 30 * 60_000);
      await submitLead({
        site,
        visit: v,
        email,
        sessionId: formSession,
        submission,
        consent,
        withPortal,
      });
      injected.repeats++;
    }
  }

  /** Simulate the next day. */
  async function runDay(dayOptions: DayOptions = {}): Promise<void> {
    const { fault = null, visitors: count, platformTrouble = false } = dayOptions;
    const r = rng.fork(`day-${day}`);
    const start = new Date(firstDay.getTime() + day * DAY);
    await advance(new Date(start.getTime() + 5 * HOUR));

    // Yesterday's follow-up work by the sales team, in the morning.
    const due = planned.filter((p) => p.day <= day);
    for (const item of due) planned.splice(planned.indexOf(item), 1);
    for (const item of due) {
      clock.now = new Date(clock.now.getTime() + 60_000);
      await item.run();
    }
    if (platformTrouble) {
      if (r.chance(0.4)) meta.failNext("hang");
      if (r.chance(0.35)) google.willAnswer(r.pick(["FAILED", "PARTIAL_SUCCESS", "SUCCESS"]));
      if (r.chance(0.2)) {
        meta.failNext({
          status: 400,
          body: { error: { message: "Invalid parameter (fake)", code: 100, fbtrace_id: "FAKE-x" } },
        });
      }
    }
    if (platformTrouble && microsoft && tiktok) {
      if (r.chance(0.2)) microsoft.failNext("hang");
      if (r.chance(0.2)) {
        microsoft.failNext({
          status: 200,
          body: { PartialErrors: [{ Code: 5604, ErrorCode: "Invalid click ID (fake)", Index: 0 }] },
        });
      }
      if (r.chance(0.2)) tiktok.failNext("hang");
    }
    await drain();

    const total = count ?? r.int(5, 9);
    for (let i = 0; i < total; i++) {
      const v = r.fork(`visit-${i}`);
      const at = new Date(
        Math.max(clock.now.getTime(), start.getTime() + 6 * HOUR + (i * 12 * HOUR) / total),
      );
      clock.now = at;
      const channel = v.next();
      const consent = v.next();
      await visit(
        {
          at,
          site: v.chance(0.75) ? saas : rehab,
          channel: channelOf(channel, more),
          consent: consent < 0.78 ? "granted" : consent < 0.9 ? "denied" : "unspecified",
          gpc: v.chance(fault === "gpc" ? 0.35 : 0.08),
          submits: v.chance(0.65),
        },
        fault,
        v,
      );
    }
    await drain();
    // Late evening: Google's six hours have passed for the morning's clicks.
    await advance(new Date(start.getTime() + 23 * HOUR));
    day++;
  }

  /** The next lead's contact write, or website conversion, fails every retry and is dead-lettered. */
  function breakNext(what: keyof typeof breaking): void {
    breaking[what] = true;
  }

  /** The mock CRM's click properties of one contact (`ops trace` reads these). */
  async function readCrm(portal: bigint, contactId: bigint) {
    const contact = await getConversionContact(hubspotClient, contactId);
    if (!contact || portal !== portalId) return null;
    const p = contact.properties;
    return resolveClickIds({
      gclid: p.click_gclid,
      fbclid: p.click_fbclid,
      fbc: p.click_fbc,
      msclkid: p.click_msclkid,
      ttclid: p.click_ttclid,
    });
  }

  return {
    tag,
    portalId,
    schema: schema.schema,
    boss,
    deps,
    sites: { saas, rehab },
    scope: { siteIds: [saas.id, rehab.id], portalIds: [portalId] },
    showedStageIds: new Map([[portalId.toString(), SHOWED_STAGE_ID]]),
    hubspot,
    meta,
    google,
    microsoft,
    tiktok,
    accessLog,
    injected,
    clock,
    day: () => day,
    runDay,
    drain,
    advance,
    crmChange,
    breakNext,
    readCrm,
    /** Stop the fakes. `drop` also removes the queue schema (the app's rows stay: the ledger is append-only). */
    async close({ drop = true }: { drop?: boolean } = {}) {
      await Promise.all([hubspot, meta, google, microsoft, tiktok].map((fake) => fake?.close()));
      if (drop) await schema.drop();
      else await boss.stop({ timeout: 2_000 });
    },
  };
}

export type World = Awaited<ReturnType<typeof startWorld>>;
