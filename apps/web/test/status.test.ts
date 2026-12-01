import { randomInt, randomUUID } from "node:crypto";
import { loadEnv, redactText } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testLead } from "../lib/demo/test-lead.ts";
import { isFictionalPhone } from "../lib/lead/submit.ts";
import { cached } from "../lib/status/cache.ts";
import { loadStatus, type Status } from "../lib/status/load.ts";
import { StatusView } from "../lib/status/view.tsx";
import { config } from "../proxy.ts";

/**
 * The public status page shows counts only. Rows carrying a distinct marker in every free-text and
 * identifying column are seeded; none of it may reach the data or the rendered page.
 */
const tag = randomUUID().replaceAll("-", "").slice(0, 10);
const secret = (name: string) => `zz${name}${tag}`;
const contactId = BigInt(700_000_000_000 + randomInt(1_000_000_000));
const render = (status: Status | null) =>
  renderToStaticMarkup(createElement(StatusView, { status }));

let prisma: PrismaClient;
let before: Status;
let after: Status;
const private_: string[] = [];
const now = new Date();
const count = (status: Status, stage: string, outcome: string) =>
  status.stages.find((s) => s.stage === stage)?.outcomes.find((o) => o.outcome === outcome) ?? {
    today: 0,
    week: 0,
  };

beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  before = await loadStatus(prisma, { now: new Date() });
  const site = await prisma.site.create({
    data: {
      key: `status-${tag}`,
      name: secret("sitename"),
      domain: `${secret("domain")}.example.com`,
      vertical: "b2b_saas",
      timeZone: "UTC",
      sensitive: false,
    },
  });
  const lead = await prisma.lead.create({
    data: {
      siteId: site.id,
      source: "web_form",
      browserEventId: randomUUID(),
      sessionId: randomUUID(),
      email: `${secret("mail")}@example.com`,
      firstName: secret("first"),
      lastName: secret("last"),
      phone: "+12015550173",
      companyName: secret("company"),
      jobTitle: secret("job"),
      message: secret("message"),
      submission: { note: secret("submission") },
      submittedAt: now,
      submittedTimeZone: "UTC",
      submittedAtLocal: now.toISOString().slice(0, 19),
      hubspotPortalId: contactId,
      hubspotContactId: contactId,
      triageDisposition: "qualified",
      dispositionAt: now,
    },
  });
  const run = await prisma.agentRun.create({
    data: {
      leadId: lead.id,
      workflowId: secret("workflow"),
      workflowVersion: 1,
      mode: "propose",
      proposalRunId: secret("proposal"),
      inputHash: secret("hash"),
      status: "paused",
      output: { quote: secret("quote") },
    },
  });
  const approval = await prisma.approval.create({
    data: {
      agentRunId: run.id,
      simContextId: secret("context"),
      diff: { value: secret("diff") },
      decision: "approved",
      approver: secret("approver"),
      comment: secret("comment"),
      decidedAt: now,
    },
  });
  const event = await prisma.conversionEvent.create({
    data: {
      leadId: lead.id,
      eventId: lead.browserEventId as string,
      action: "lead",
      occurrenceKey: "",
      tier: "secondary",
      recordedBy: "website",
      eventTime: now,
      routingDecision: { why: secret("routing") },
      ruleVersion: "routing-1",
    },
  });
  await prisma.deliveryStatus.create({
    data: {
      conversionEventId: event.id,
      destination: "meta",
      state: "rejected",
      reason: secret("reason"),
    },
  });
  after = await loadStatus(prisma, { now: new Date() });
  private_.push(
    tag,
    "+12015550173",
    "5550173",
    "@example",
    String(contactId),
    site.id,
    lead.id,
    lead.browserEventId as string,
    lead.sessionId as string,
    run.id,
    approval.id,
    event.id,
  );
});

afterAll(async () => {
  await prisma?.$disconnect();
});

describe("the public status page", () => {
  it("counts the seeded records, today and over 7 days", () => {
    for (const [stage, outcome] of [
      ["Leads", "web_form"],
      ["Triage result on the lead", "qualified"],
      ["Agent runs", "paused"],
      ["Approvals", "approved"],
      ["Conversion events", "lead"],
      ["Delivery state, per platform", "meta: rejected"],
    ] as const) {
      const was = count(before, stage, outcome);
      const is = count(after, stage, outcome);
      // At least: other suites write to the same database.
      expect(is.today, stage).toBeGreaterThanOrEqual(was.today + 1);
      expect(is.week, stage).toBeGreaterThanOrEqual(was.week + 1);
    }
  });

  it("reports the app's queues, each with a depth", () => {
    expect(after.queues?.map((q) => q.queue)).toContain("conversion-meta");
    for (const queue of after.queues ?? []) {
      expect(queue.waiting + queue.active + queue.deadLettered).toBeGreaterThanOrEqual(0);
    }
  });

  it.each(["data", "page"] as const)("has no personal data or record ID in its %s", (kind) => {
    const text = kind === "data" ? JSON.stringify(after) : render(after);
    expect(private_.length).toBeGreaterThan(8);
    for (const value of private_) expect(text).not.toContain(value);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.\w+/);
    expect(text).not.toContain("+1");
    if (kind === "page") expect(redactText(text)).toBe(text);
  });

  it("needs no passcode", () => {
    expect(config.matcher.some((m) => "/status".startsWith(m.replace(":path*", "")))).toBe(false);
  });

  it("says unknown, not zero, when something can't be read", () => {
    expect(render(null)).toContain("the state of the pipeline is unknown");
    expect(render({ ...after, queues: null })).toContain("depth unknown");
    const failed = render({
      ...after,
      reconciliation: {
        clickDateFrom: "2026-11-01",
        clickDateTo: "2026-11-30",
        timeZone: "UTC",
        ruleVersion: "recon-1",
        status: "failed",
        unexplainedGap: null,
        startedAt: now,
        completedAt: now,
        released: [],
      },
    });
    expect(failed).toContain('data-gap="unknown"');
    expect(render({ ...after, simulated: true })).toContain("in-process fakes");
  });
});

describe("the cache in front of it", () => {
  it("reads once per period and doesn't keep a failure", async () => {
    let clock = 0;
    let reads = 0;
    const read = cached(
      30_000,
      async () => {
        reads++;
        if (reads === 1) throw new Error("down");
        return reads;
      },
      () => clock,
    );
    await expect(read()).rejects.toThrow("down");
    expect(await read()).toBe(2);
    clock = 29_999;
    expect(await read()).toBe(2);
    clock = 30_000;
    expect(await read()).toBe(3);
  });
});

describe("the generated test lead", () => {
  it("uses a reserved domain and a reserved phone number, new each time", () => {
    const made = [0, 0.5, 0.999999].map((n) => testLead(() => n));
    made.push(...Array.from({ length: 200 }, () => testLead()));
    for (const lead of made) {
      expect(lead.email).toMatch(/^test\.lead\.[a-z0-9]+@example\.com$/);
      expect(isFictionalPhone(lead.phone as string), lead.phone).toBe(true);
      expect(lead.first_name).toBeTruthy();
    }
    expect(new Set(made.slice(3).map((lead) => lead.email)).size).toBe(200);
  });
});
