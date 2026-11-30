import {
  ensureContactProperties,
  HubSpotClient,
  seedInputs,
  upsertContactsByEmail,
} from "@repo/crm-hubspot";
import { type FakeHubSpot, startFakeHubSpot } from "@repo/crm-hubspot/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSales, type SalesOptions } from "../src/scenario/sales.ts";

// The sales simulator against the in-process fake (not HubSpot).
let fake: FakeHubSpot;
let integration: HubSpotClient;
let sales: HubSpotClient;
let lines: string[];

beforeEach(async () => {
  fake = await startFakeHubSpot({
    token: "integration-key",
    acceptToken: (token) => token === "sales-key",
    sourceIdFor: (bearer) => (bearer === "sales-key" ? "777" : "111"),
  });
  const rateLimit = { maxRequests: 1_000, windowMs: 1_000 };
  integration = new HubSpotClient({ token: "integration-key", baseUrl: fake.url, rateLimit });
  sales = new HubSpotClient({ token: "sales-key", baseUrl: fake.url, rateLimit });
  await ensureContactProperties(integration);
  await upsertContactsByEmail(integration, seedInputs("demo", 42));
  fake.requests.length = 0;
  lines = [];
});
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
});
