import { randomInt, randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { signatureV3 } from "@repo/crm-hubspot";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { createConversionHandler } from "@repo/delivery";
import { ensureQueues, failureOutput, type PgBoss } from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema } from "@repo/queue/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drainAfterResponse } from "../lib/after-drain.ts";
import { handleCollect } from "../lib/capture/collect.ts";
import { handleCorrectionDecision } from "../lib/console/correction-decision.ts";
import { guarded } from "../lib/guarded.ts";
import { ingestHubSpotEvents } from "../lib/hubspot/intake.ts";
import { completeHubSpotOAuth } from "../lib/hubspot/oauth.ts";
import { handleHubSpotWebhook } from "../lib/hubspot/webhook.ts";
import { handleLead, type LeadDeps } from "../lib/lead/submit.ts";
import { handleDecision } from "../lib/sim/decision.ts";
import { handleApprovalNotification } from "../lib/sim/notification.ts";

// The main paths with synthetic personal data, their default loggers left in place: none of it may reach the
// console or the process's output.
const marker = randomUUID().slice(0, 8);
const pii = {
  email: `zyx.${marker}@example.com`,
  firstName: "Zyxwolda",
  lastName: "Quarrington",
  phone: "+1 201-555-0187",
  ip: "203.0.113.77",
  gclid: `Pii-Gclid-${marker}`,
  fbclid: `Pii-Fbclid-${marker}`,
  token: ["pat", "na1", `${marker}-0000-1111-2222`].join("-"),
  passcode: `wrong-passcode-${marker}-000000`,
  code: `pii-oauth-code-${marker}`,
};
/** An error as an outside service or a driver might word it. */
const leak = () =>
  new Error(
    `contact ${pii.email} {"firstname":"${pii.firstName}","lastname":"${pii.lastName}"} ` +
      `phone ${pii.phone} from ${pii.ip} ?gclid=${pii.gclid}&fbclid=${pii.fbclid} Bearer ${pii.token}`,
  );

let prisma: PrismaClient;
let schema: IsolatedSchema;
let boss: PgBoss;
let output = "";

beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  schema = await createIsolatedSchema(loadEnv(["databaseDirect"]).DIRECT_URL);
  boss = schema.boss();
  await boss.start();
  await ensureQueues(boss);
  const keep = (...parts: unknown[]) => {
    output += `${parts.map((part) => (part instanceof Error ? part.stack : String(part))).join(" ")}\n`;
  };
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(keep);
  }
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, "write").mockImplementation((chunk) => {
      keep(chunk);
      return true;
    });
  }
});
afterAll(async () => {
  vi.restoreAllMocks();
  await schema?.drop();
  await prisma?.$disconnect();
});

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost:3100/api/x", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": pii.ip, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const lead = () => ({
  site_key: "saas",
  form_id: "demo-request",
  event_id: randomUUID(),
  email: pii.email,
  first_name: pii.firstName,
  last_name: pii.lastName,
  phone: pii.phone,
  company: "Kestrel Freight",
  message: `Call ${pii.firstName} on ${pii.phone}`,
  "cf-turnstile-response": pii.token,
  gclid: pii.gclid,
  fbclid: pii.fbclid,
  consent_ad_storage: "granted",
  consent_analytics_storage: "granted",
});

describe("logs", () => {
  it("capture and the lead form", async () => {
    await handleCollect(post(lead()), { prisma });
    const deps: LeadDeps = {
      prisma,
      boss,
      verifyTurnstile: async () => ({ outcome: "passed" }),
      dailyCap: 100_000,
    };
    expect((await handleLead(post(lead()), deps)).status).toBe(201);
    // The inline CRM write fails with an error that quotes the person.
    const failing: LeadDeps = {
      ...deps,
      hubspot: {
        portalId: BigInt(610_000_000_000 + randomInt(1_000_000)),
        clientFor: () => {
          throw leak();
        },
      },
    };
    expect((await handleLead(post(lead()), failing)).status).toBe(201);
    await handleLead(post(lead()), {
      ...deps,
      verifyTurnstile: async () => ({ outcome: "unknown", reason: "TimeoutError" }),
    });
    expect(output).toContain("inline hubspot upsert failed");
  });

  it("an error that escapes a handler, a real database error included", async () => {
    await guarded("test", async () => {
      throw leak();
    });
    const response = await guarded("test", async () => {
      await prisma.lead.create({
        data: { email: pii.email, firstName: pii.firstName, nonsense: pii.lastName } as never,
      });
      return new Response();
    });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain(marker);
    expect(output).toContain("PrismaClientValidationError");
  });

  it("the webhook: accepted, unreadable, and not stored", async () => {
    const clientSecret = "test-client-secret-pii";
    const publicWebhookUrl = "https://hooks.example.test/api/x";
    const portalId = 710_000_000 + randomInt(1_000_000);
    const event = (objectId: number) => ({
      eventId: randomInt(1_000_000_000),
      subscriptionId: 2,
      portalId,
      appId: 3,
      occurredAt: Date.now(),
      subscriptionType: "contact.propertyChange",
      propertyName: "email",
      propertyValue: pii.email,
      attemptNumber: 0,
      objectId,
    });
    const signed = (body: string) => {
      const timestamp = String(Date.now());
      return post(body, {
        "x-hubspot-request-timestamp": timestamp,
        "x-hubspot-signature-v3": signatureV3({
          method: "POST",
          uri: publicWebhookUrl,
          rawBody: body,
          timestamp,
          clientSecret,
        }),
      });
    };
    const config = { clientSecret, publicWebhookUrl };
    const ingest = (events: Parameters<typeof ingestHubSpotEvents>[2]) =>
      ingestHubSpotEvents(prisma, boss, events).then((summary) => ({ ...summary }));
    const send = (body: string, over: object = { ingest }) =>
      handleHubSpotWebhook(signed(body), { ...config, ...over });
    expect((await send(JSON.stringify([event(1)]))).status).toBe(200);
    expect((await send(`{"email":"${pii.email}"`)).status).toBe(400);
    expect((await send(JSON.stringify([{ email: pii.email }]))).status).toBe(400);
    const failed = await send(JSON.stringify([event(2)]), {
      ingest: async () => {
        throw leak();
      },
      capture: async () => {
        throw leak();
      },
    });
    expect(failed.status).toBe(500);
    await handleHubSpotWebhook(post(JSON.stringify([event(3)])), config);
    expect(output).toContain("hubspot webhook not stored");
  });

  it("approvals, corrections, the OAuth callback and the drain", async () => {
    const secret = "test-approval-secret-pii-000000";
    const notify = (body: unknown, record = async () => ({ outcome: "unknown_run" as const })) =>
      guarded("sim approvals", () =>
        handleApprovalNotification(
          post(body, {
            "x-sim-approval-secret": secret,
            "x-webhook-timestamp": String(Date.now()),
          }),
          {
            secret,
            record,
          },
        ),
      );
    const proposal = {
      resumeEndpoint: "http://localhost:3000/api/resume/wf/run-1/ctx",
      contactId: "1",
      proposal: {
        triage_disposition: "qualified",
        hs_lead_status: "OPEN",
        lifecyclestage: "marketingqualifiedlead",
        route: "sales",
        owner: "sales_queue",
        extracted: [{ field: "contact", value: pii.email, evidence: pii.phone }],
        rationale: `${pii.firstName} asked`,
        confidence: 0.9,
      },
      checks: [],
      changes: [],
    };
    await notify(proposal);
    await notify({ ...proposal, proposal: { rationale: pii.email } });
    await notify(proposal, async () => {
      throw leak();
    });

    const fields = {
      decision: "approve",
      passcode: pii.passcode,
      approver: pii.firstName,
      comment: pii.email,
      fingerprint: "0".repeat(64),
    };
    const form = () =>
      new Request("http://localhost:3100/api/x", {
        method: "POST",
        body: new URLSearchParams(fields),
      });
    const unused = async () => {
      throw new Error("not reached");
    };
    await handleDecision(form(), randomUUID(), { passcode: "right".repeat(5), decide: unused });
    await handleCorrectionDecision(form(), randomUUID(), {
      passcode: "right".repeat(5),
      decide: unused,
    });

    await completeHubSpotOAuth(
      new Request(`http://localhost:3100/api/hubspot/oauth/callback?code=${pii.code}`),
      {
        clientId: "client",
        clientSecret: pii.token,
        redirectUri: "http://localhost:3100/api/hubspot/oauth/callback",
        tokenUrl: "http://localhost:1/token",
        encryptionKey: Buffer.alloc(32),
        store: { save: unused, load: unused },
        passcode: undefined,
        fetch: async () =>
          Response.json({ status: "BAD_AUTH_CODE", message: pii.email }, { status: 400 }),
      },
    );

    await drainAfterResponse(`postgresql://app:${pii.token}@localhost:1/none`);
    expect(output).toContain("after() drain failed");
  });

  it("a failed job: its stored output and the delivery handler's line", async () => {
    const stored = JSON.stringify(failureOutput(leak()));
    expect(stored).not.toContain(marker);
    expect(stored).toContain("contact [email]");
    const handler = createConversionHandler("meta", {
      prisma,
      boss: () => boss,
    } as never);
    await expect(handler({ id: "job-1", data: { kind: pii.email } } as never)).rejects.toThrow();
  });

  it("none of it carried the personal data", () => {
    // Enough ran to mean something.
    expect(output.split("\n").length).toBeGreaterThan(12);
    for (const [name, value] of Object.entries(pii)) {
      expect.soft(output, name).not.toContain(value);
    }
    expect.soft(output).not.toContain(`zyx.${marker}`);
    expect.soft(output).not.toContain("201-555-0187");
  });
});
