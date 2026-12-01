import { randomInt, randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { signatureV3 } from "@repo/crm-hubspot";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as simApprovals } from "../app/api/sim/approvals/route.ts";
import { POST as hubspotWebhook } from "../app/api/webhooks/hubspot/route.ts";

// Every signed entry point, through its route: a missing, wrong or stale signature is refused before the
// body is parsed, and writes nothing to the real Postgres.
const clientSecret = "test-client-secret-signatures";
const webhookUrl = "https://hooks.example.test/api/webhooks/hubspot";
const simSecret = "test-approval-secret-signatures";

let prisma: PrismaClient;
beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(() => {
  vi.stubEnv("HUBSPOT_CLIENT_SECRET", clientSecret);
  vi.stubEnv("PUBLIC_WEBHOOK_URL", webhookUrl);
  vi.stubEnv("SIM_APPROVAL_SECRET", simSecret);
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/webhooks/hubspot", () => {
  const portalId = 700_000_000 + randomInt(1_000_000);
  const body = JSON.stringify([
    {
      eventId: 1,
      subscriptionId: 2,
      portalId,
      appId: 3,
      occurredAt: Date.now(),
      subscriptionType: "contact.creation",
      attemptNumber: 0,
      objectId: 4,
    },
  ]);

  function post(options: { secret?: string; sentAt?: number; sent?: string; unsigned?: true }) {
    const timestamp = String(options.sentAt ?? Date.now());
    const signature = signatureV3({
      method: "POST",
      uri: webhookUrl,
      rawBody: body,
      timestamp,
      clientSecret: options.secret ?? clientSecret,
    });
    return hubspotWebhook(
      new Request("http://localhost:3100/api/webhooks/hubspot", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(options.unsigned
            ? {}
            : { "x-hubspot-signature-v3": signature, "x-hubspot-request-timestamp": timestamp }),
        },
        body: options.sent ?? body,
      }),
    );
  }
  const stored = () => prisma.crmEvent.count({ where: { portalId: BigInt(portalId) } });

  it("refuses a body over the cap unread, even a signed one, and writes nothing", async () => {
    // 300 kB of padding: far above a batch of 100 events. The cap is on the bytes as they arrive.
    const big = `[${"0,".repeat(150_000)}0]`;
    const response = await post({ sent: big });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ ok: false, error: "body_too_large" });
    expect(await stored()).toBe(0);
  });

  it.each([
    ["no signature", { unsigned: true as const }, "missing_signature"],
    ["another secret", { secret: "not-the-client-secret" }, "signature_mismatch"],
    [
      "a changed body",
      { sent: body.replace('"objectId":4', '"objectId":5') },
      "signature_mismatch",
    ],
    // Not JSON at all: still 401, so nothing parsed it.
    ["an unsigned non-JSON body", { sent: "{" }, "signature_mismatch"],
    ["a stale timestamp", { sentAt: Date.now() - 6 * 60_000 }, "timestamp_too_old"],
    ["a future timestamp", { sentAt: Date.now() + 6 * 60_000 }, "timestamp_in_future"],
  ])("refuses %s and writes nothing", async (_name, options, reason) => {
    const response = await post(options);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ reason });
    expect(await stored()).toBe(0);
  });

  it.each(["HUBSPOT_CLIENT_SECRET", "PUBLIC_WEBHOOK_URL"])("is a 503 without %s", async (name) => {
    vi.stubEnv(name, "");
    expect((await post({})).status).toBe(503);
    expect(await stored()).toBe(0);
  });
});

describe("POST /api/sim/approvals", () => {
  const runId = randomUUID();
  const notify = (secret: string | null) =>
    simApprovals(
      new Request("http://localhost:3100/api/sim/approvals", {
        method: "POST",
        headers: secret === null ? {} : { "x-sim-approval-secret": secret },
        body: "{",
      }),
    );
  const stored = () => prisma.approval.count({ where: { agentRun: { proposalRunId: runId } } });

  it("refuses the right secret with a stale timestamp, before parsing", async () => {
    const stale = await simApprovals(
      new Request("http://localhost:3100/api/sim/approvals", {
        method: "POST",
        headers: {
          "x-sim-approval-secret": simSecret,
          "x-webhook-timestamp": String(Date.now() - 3_600_000),
        },
        body: "{",
      }),
    );
    expect(stale.status).toBe(401);
    expect(await stored()).toBe(0);
  });

  // The secret is also checked on its own: a rotated-out one is refused.
  it.each([
    ["no secret", null],
    ["a wrong secret", "wrong-secret-000000000000000"],
    ["a rotated-out secret", "test-approval-secret-previous"],
  ])("refuses %s before parsing, and writes nothing", async (_name, secret) => {
    // Not JSON: a 401 rather than a 400 shows the body was never parsed.
    expect((await notify(secret)).status).toBe(401);
    expect(await stored()).toBe(0);
  });

  it.each(["", "too-short"])("is a 503 when the secret is %j", async (value) => {
    vi.stubEnv("SIM_APPROVAL_SECRET", value);
    expect((await notify(value)).status).toBe(503);
    expect(await stored()).toBe(0);
  });
});
