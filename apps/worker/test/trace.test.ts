import { randomUUID } from "node:crypto";
import { loadEnv, ROUTING_RULE_VERSION } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { trace } from "@repo/reconciliation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// `ops trace`, "appears once": one conversion per person per site per destination, as routing counts it.
let prisma: PrismaClient;
beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
afterAll(async () => {
  await prisma?.$disconnect();
});

type State = [
  state: "accepted" | "partial" | "pending" | "rejected" | "not_sent_policy",
  reason?: string,
];
const DAY = "2026-11-20";

/** One person's form, sent as often as there are states, each submission's row at Meta in that state. */
async function submissions(states: State[]) {
  const key = `trace-${randomUUID()}`;
  const site = await prisma.site.create({
    data: {
      key,
      name: key,
      domain: `${key}.example.com`,
      vertical: "b2b_saas",
      timeZone: "UTC",
      sensitive: false,
    },
  });
  const ids: string[] = [];
  for (const [n, [state, reason]] of states.entries()) {
    const submittedAt = new Date(`${DAY}T0${n}:00:00Z`);
    const lead = await prisma.lead.create({
      data: {
        source: "web_form",
        siteId: site.id,
        browserEventId: randomUUID(),
        email: `${key}@example.com`,
        submittedAt,
        submittedTimeZone: "UTC",
        submittedAtLocal: submittedAt.toISOString(),
      },
    });
    const event = await prisma.conversionEvent.create({
      data: {
        leadId: lead.id,
        eventId: randomUUID(),
        action: "lead",
        tier: "secondary",
        recordedBy: "website",
        eventTime: submittedAt,
        routingDecision: {},
        ruleVersion: ROUTING_RULE_VERSION,
        deliveryStatuses: {
          create: {
            destination: "meta",
            state,
            reason: reason ?? null,
            ruleVersion: state === "not_sent_policy" ? ROUTING_RULE_VERSION : null,
          },
        },
      },
    });
    ids.push(event.id);
  }
  const result = await trace(prisma, {
    from: DAY,
    to: DAY,
    now: new Date("2026-11-30T00:00:00Z"),
    scope: { siteIds: [site.id] },
    sample: 100,
  });
  return ids.map(
    (id) =>
      result.records.find((r) => r.recordId === id && r.destination === "meta")?.checks.appears_once
        .verdict,
  );
}

describe("a repeat submission in `ops trace`", () => {
  it("passes when routing withheld the repeat", async () => {
    expect(await submissions([["accepted"], ["not_sent_policy", "repeat_submission"]])).toEqual([
      "pass",
      "pass",
    ]);
  });

  it("passes while an earlier, refused one waits to be routed again", async () => {
    // `ops redeliver` reopened the first; routing will now find the second counted and withhold it.
    expect(await submissions([["pending", "reopened: bad_data"], ["accepted"]])).toEqual([
      "pass",
      "pass",
    ]);
  });

  it.each<[string, State]>([
    ["accepted", ["accepted"]],
    ["partly accepted", ["partial", "one of two"]],
    ["on its way", ["pending", "sending"]],
    ["being processed", ["pending", "processing"]],
  ])("fails when a second one of the person's is %s", async (_name, second) => {
    expect(await submissions([["accepted"], second])).toEqual(["fail", "fail"]);
  });
});
