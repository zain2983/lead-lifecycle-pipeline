import {
  ensureContactProperties,
  HubSpotApiError,
  HubSpotClient,
  seedInputs,
  upsertContactsByEmail,
} from "@repo/crm-hubspot";
import {
  DEFAULT_DEAL_PIPELINE,
  type FakeHubSpot,
  type FakePipeline,
  startFakeHubSpot,
} from "@repo/crm-hubspot/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSales, type SalesOptions } from "../src/scenario/sales.ts";

// The sales simulator against the in-process fake (not HubSpot).
let fake: FakeHubSpot;
let integration: HubSpotClient;
let sales: HubSpotClient;
let lines: string[];

async function setUp(dealPipelines?: FakePipeline[]) {
  fake = await startFakeHubSpot({
    token: "integration-key",
    acceptToken: (token) => token === "sales-key",
    sourceIdFor: (bearer) => (bearer === "sales-key" ? "777" : "111"),
    ...(dealPipelines ? { dealPipelines } : {}),
  });
  const rateLimit = { maxRequests: 1_000, windowMs: 1_000 };
  integration = new HubSpotClient({ token: "integration-key", baseUrl: fake.url, rateLimit });
  sales = new HubSpotClient({ token: "sales-key", baseUrl: fake.url, rateLimit });
  await ensureContactProperties(integration);
  await upsertContactsByEmail(integration, seedInputs("demo", 42));
  fake.requests.length = 0;
  lines = [];
}
/** Another account: the same seeded contacts, these deal pipelines. */
async function withPipelines(dealPipelines: FakePipeline[]) {
  await fake.close();
  await setUp(dealPipelines);
}
beforeEach(() => setUp());
afterEach(() => fake.close());

const run = (over: Partial<SalesOptions> = {}) =>
  runSales(
    { integration, sales, log: (line) => void lines.push(line) },
    {
      days: 60,
      seed: 42,
      limit: 5,
      simulateTriage: true,
      dryRun: false,
      showedStageId: "900123",
      ...over,
    },
  );

const PIPELINES = "/crm/pipelines/2026-09/0-3";
const dealCreates = () =>
  fake.requests.filter((r) => r.method === "POST" && r.path === "/crm/objects/2026-09/0-3");
const renewals: FakePipeline = {
  id: "55501",
  label: "Renewals",
  displayOrder: 0,
  stages: [{ id: "55502", label: "Renewal due", displayOrder: 0 }],
};

const contactWrites = (token: string) =>
  fake.requests.filter(
    (r) => r.method === "PATCH" && r.path.includes("/contacts/") && r.bearer === token,
  );

describe("pnpm scenario sales", () => {
  it("does nothing without approved-qualified leads", async () => {
    expect(await run({ simulateTriage: false })).toMatchObject({ planned: 0, written: 0 });
  });

  it("labels as simulated triage with the integration key, and sells with its own", async () => {
    const summary = await run();
    expect(summary.planned).toBeGreaterThan(0);
    expect(summary.planned).toBeLessThanOrEqual(5);
    expect(summary).toMatchObject({ failed: 0, unknown: 0, triaged: summary.planned });
    for (const request of contactWrites("integration-key")) {
      expect(request.body).toEqual({
        properties: { triage_disposition: "qualified", triage_source: "simulated_triage" },
      });
    }
    for (const request of contactWrites("sales-key")) {
      expect(request.body).toEqual({ properties: { lifecyclestage: "salesqualifiedlead" } });
    }
    const dealWrites = fake.writes().filter((r) => r.path.includes("0-3"));
    expect(dealWrites.length).toBeGreaterThan(0);
    expect(dealWrites.every((r) => r.bearer === "sales-key")).toBe(true);
    const output = lines.join("\n");
    expect(output).toContain("sourceType INTEGRATION, sourceId 777");
    expect(output).not.toMatch(/@/);
  });

  it("writes nothing twice, and nothing on a dry run", async () => {
    await run({ dryRun: true });
    expect(fake.writes()).toEqual([]);
    await run({ limit: 20 });
    expect(await run({ limit: 20 })).toMatchObject({ failed: 0, written: 0 });
  });

  it("shows HubSpot's refusal as it came, once, and keeps the other steps", async () => {
    fake.failNext(
      { path: /associations|0-3|contacts\/\d+$/, method: "POST" },
      {
        status: 403,
        body: { status: "error", category: "MISSING_SCOPES", message: "missing deal scopes" },
      },
    );
    const summary = await run();
    expect(summary.failed).toBe(1);
    expect(lines.join("\n")).toContain("403");
    expect(lines.join("\n")).toContain("MISSING_SCOPES");
    expect(contactWrites("sales-key").length).toBe(summary.planned);
  });

  it("names the account's deal pipeline on every new deal, read from HubSpot once", async () => {
    const summary = await run({ limit: 20 });
    expect(summary).toMatchObject({ failed: 0, unknown: 0 });
    expect(dealCreates().length).toBeGreaterThan(1);
    for (const request of dealCreates()) {
      expect(request.body).toMatchObject({
        properties: { pipeline: "default", dealstage: "appointmentscheduled" },
      });
    }
    expect(fake.requests.filter((r) => r.path === PIPELINES)).toHaveLength(1);
    // Deals are read with the key that writes them: the demo account's integration key has no deal scopes.
    const dealReads = fake.requests.filter(
      (r) =>
        r.method === "GET" &&
        (r.path === PIPELINES ||
          r.path.includes("/0-3/") ||
          r.query.includes("associations=deals")),
    );
    expect(dealReads.length).toBeGreaterThan(dealCreates().length);
    expect(dealReads.every((r) => r.bearer === "sales-key")).toBe(true);
    const output = lines.join("\n");
    expect(output).toContain('pipeline  new deals go in "Sales Pipeline" (default)');
    // The "Meeting showed" stage is custom: one the fake's default pipeline doesn't have.
    expect(output).toContain("pipeline default has no stage 900123");
  });

  it("the fake refuses a deal with no pipeline, as the demo account did", async () => {
    const refusal = await sales
      .request({
        method: "POST",
        path: "/crm/objects/2026-09/0-3",
        body: { properties: { dealname: "synthetic deal", dealstage: "appointmentscheduled" } },
      })
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(HubSpotApiError);
    expect(refusal).toMatchObject({ status: 400 });
    expect((refusal as HubSpotApiError).body).toContain("required properties missing: [pipeline]");
  });

  it("picks the pipeline that has the start stage, not the first one listed", async () => {
    await withPipelines([renewals, { ...DEFAULT_DEAL_PIPELINE, id: "8675309", displayOrder: 1 }]);
    expect(await run()).toMatchObject({ failed: 0, unknown: 0 });
    expect(dealCreates().length).toBeGreaterThan(0);
    for (const request of dealCreates()) {
      expect(request.body).toMatchObject({ properties: { pipeline: "8675309" } });
    }
  });

  it("says once that no pipeline has the start stage, makes no deal, and keeps the other steps", async () => {
    await withPipelines([renewals]);
    const summary = await run();
    expect(summary).toMatchObject({ failed: 1, unknown: 0 });
    expect(dealCreates()).toEqual([]);
    expect(lines.join("\n")).toContain(
      "no active deal pipeline in this account has the stage appointmentscheduled",
    );
    expect(contactWrites("sales-key").length).toBe(summary.planned);
  });
});
