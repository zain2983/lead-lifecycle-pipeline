import { randomUUID } from "node:crypto";
import { test as base, expect, type Page } from "@playwright/test";
import { createPrismaClient, type PrismaClient } from "@repo/db";

/**
 * Shared by the browser tests: a database handle, and a network fence. The browser may reach this app (both
 * host names) and Cloudflare's Turnstile; every other request is aborted, so no test can call an ad platform.
 */
const ALLOWED = new Set(["localhost", "127.0.0.1", "challenges.cloudflare.com"]);

const CSP_VIOLATION = "CSP-VIOLATION";

export const BOOKING_ORIGIN = "http://127.0.0.1:3100";

export const test = base.extend<{ db: PrismaClient }, { prisma: PrismaClient }>({
  context: async ({ context }, use) => {
    await context.route("**/*", (route) =>
      ALLOWED.has(new URL(route.request().url()).hostname) ? route.fallback() : route.abort(),
    );
    // Every test also checks the Content-Security-Policy: nothing on this app's pages may be blocked by it.
    const blocked: string[] = [];
    await context.addInitScript((prefix) => {
      if (!["localhost", "127.0.0.1"].includes(location.hostname)) return;
      document.addEventListener("securitypolicyviolation", (event) =>
        console.error(`${prefix} ${event.violatedDirective} ${event.blockedURI}`),
      );
    }, CSP_VIOLATION);
    context.on("console", (message) => {
      if (message.text().startsWith(CSP_VIOLATION)) blocked.push(message.text());
    });
    await use(context);
    expect(blocked).toEqual([]);
  },
  prisma: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires the destructuring.
    async ({}, use) => {
      const url = process.env.DATABASE_URL;
      if (!url) throw new Error("DATABASE_URL is not set");
      const prisma = createPrismaClient(url);
      await use(prisma);
      await prisma.$disconnect();
    },
    { scope: "worker" },
  ],
  db: async ({ prisma }, use) => use(prisma),
});

export { expect };

/** Synthetic click IDs, mixed case on purpose, new for each test. */
export function clickIds() {
  const unique = randomUUID().replaceAll("-", "").slice(0, 16);
  return { gclid: `Synthetic-Gclid_${unique}`, fbclid: `IwSyntheticAbCdEf_${unique}` };
}

export const acceptAll = (page: Page) => page.getByRole("button", { name: "Accept all" }).click();
export const rejectAll = (page: Page) => page.getByRole("button", { name: "Reject all" }).click();

export async function fillForm(page: Page) {
  const email = `e2e.${randomUUID().slice(0, 12)}@example.com`;
  await page.getByLabel("First name").fill("Browser");
  await page.getByLabel("Last name").fill("Test");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Phone (optional)").fill("+1 201-555-0144");
  return email;
}

/** Press the form's button (enabled once Turnstile gave a token) and wait for the answer. */
export async function submit(page: Page, button = "Send") {
  await page.getByRole("button", { name: button }).click();
  const answer = page.getByRole("status");
  await expect(answer).toBeVisible();
  return {
    status: await answer.getAttribute("data-status"),
    eventId: (await answer.getAttribute("data-event-id")) ?? "",
  };
}

/** The session cookie appears once the server has answered `/api/collect`. */
export async function sessionCookie(page: Page, siteKey = "saas") {
  const name = `llp_sid_${siteKey}`;
  const host = new URL(page.url()).hostname;
  let value = "";
  await expect
    .poll(async () => {
      const cookies = await page.context().cookies();
      value = cookies.find((c) => c.name === name && c.domain === host)?.value ?? "";
      return value;
    })
    .not.toBe("");
  return value;
}

export const dataLayer = (page: Page) =>
  page.evaluate(() =>
    ((window as { dataLayer?: unknown[] }).dataLayer ?? []).map((entry) =>
      Object.prototype.toString.call(entry) === "[object Arguments]"
        ? Array.from(entry as ArrayLike<unknown>)
        : (entry as Record<string, unknown>),
    ),
  );

export const leadByEvent = (db: PrismaClient, eventId: string) =>
  db.lead.findUnique({
    where: { browserEventId: eventId },
    include: { consentRecords: true, conversionEvents: true, identifiers: true },
  });

export const leadByEmail = (db: PrismaClient, email: string) =>
  db.lead.findFirst({
    where: { email },
    include: { consentRecords: true, conversionEvents: true },
  });

/** What routing decided for the lead's website event, per destination: `send`, or the reason. */
export function decisions(lead: { conversionEvents: { routingDecision: unknown }[] } | null) {
  const stored = lead?.conversionEvents[0]?.routingDecision as
    | Record<string, { outcome: string; reason?: string }>
    | undefined;
  return {
    google: stored?.google?.reason ?? stored?.google?.outcome,
    meta: stored?.meta?.reason ?? stored?.meta?.outcome,
  };
}

export const field = (lead: { submission: unknown } | null, name: string) =>
  (lead?.submission as Record<string, unknown> | null)?.[name];
