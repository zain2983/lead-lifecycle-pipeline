import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isRepeatSubmission } from "../src/repeat.ts";
import { startWorld, type World } from "./helpers.ts";

/** ADR 0005, R10: which website submissions count as a repeat, from real rows. */
let world: World;
beforeAll(async () => {
  world = await startWorld();
});
afterAll(() => world.close());

type State = "accepted" | "rejected" | "not_sent_policy" | "unknown" | "pending";
const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 10, minute));

async function site() {
  const key = `repeat-${randomUUID().slice(0, 8)}`;
  return world.prisma.site.create({
    data: {
      key,
      name: key,
      domain: `${key}.example.com`,
      vertical: "b2b_saas",
      timeZone: "UTC",
    },
  });
}

async function submission(
  siteId: string,
  email: string,
  minute: number,
  options: { recorded?: "send" | "withhold"; state?: State; reason?: string } = {},
) {
  const lead = await world.prisma.lead.create({
    data: {
      siteId,
      source: "web_form",
      browserEventId: randomUUID(),
      email,
      submittedAt: at(minute),
      submittedTimeZone: "UTC",
      submittedAtLocal: at(minute).toISOString(),
    },
  });
  const event = await world.prisma.conversionEvent.create({
    data: {
      leadId: lead.id,
      eventId: lead.browserEventId as string,
      action: "lead",
      tier: "secondary",
      recordedBy: "website",
      eventTime: at(minute),
      routingDecision: { meta: { outcome: options.recorded ?? "send" } },
      ruleVersion: "routing-2",
    },
  });
  if (options.state) {
    await world.prisma.deliveryStatus.create({
      data: {
        conversionEventId: event.id,
        destination: "meta",
        state: options.state,
        reason: options.reason ?? (options.state === "accepted" ? null : "test"),
        ruleVersion: options.state === "not_sent_policy" ? "routing-2" : null,
      },
    });
  }
  return lead;
}

const repeat = (lead: Awaited<ReturnType<typeof submission>>) =>
  isRepeatSubmission(world.prisma, lead, "meta");
const person = () => `repeat.${randomUUID().slice(0, 8)}@example.com`;

describe("isRepeatSubmission (R10)", () => {
  it("counts the later of two submissions, per person, site and destination", async () => {
    const [one, other, email] = [await site(), await site(), person()];
    const first = await submission(one.id, email, 0);
    const second = await submission(one.id, email, 5);
    expect(await repeat(first)).toBe(false);
    expect(await repeat(second)).toBe(true);
    // Nothing was recorded for Google, so the earlier one may still be sent there.
    expect(await isRepeatSubmission(world.prisma, second, "google")).toBe(true);
    expect(await repeat(await submission(other.id, email, 6))).toBe(false);
    expect(await repeat(await submission(one.id, person(), 7))).toBe(false);
  });

  it.each([
    ["accepted", undefined, true],
    ["unknown", undefined, true],
    ["pending", "waiting_for_credentials", true],
    ["rejected", undefined, false],
    ["not_sent_policy", "consent_denied", false],
  ] as const)("after an earlier one that is %s: %s → %s", async (state, reason, expected) => {
    const [{ id }, email] = [await site(), person()];
    await submission(id, email, 0, { state, reason });
    expect(await repeat(await submission(id, email, 5))).toBe(expected);
  });

  it("lets the later one go when the earlier was withheld, and then holds the earlier back", async () => {
    const [{ id }, email] = [await site(), person()];
    const first = await submission(id, email, 0, { recorded: "withhold" });
    const second = await submission(id, email, 5);
    expect(await repeat(second)).toBe(false);
    const event = await world.prisma.conversionEvent.findFirstOrThrow({
      where: { leadId: second.id },
    });
    await world.prisma.deliveryStatus.create({
      data: { conversionEventId: event.id, destination: "meta", state: "accepted" },
    });
    expect(await repeat(first)).toBe(true);
  });
});
