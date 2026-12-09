import type { Page } from "@playwright/test";
import {
  acceptAll,
  BOOKING_ORIGIN,
  clickIds,
  decisions,
  expect,
  field,
  fillForm,
  leadByEmail,
  leadByEvent,
  rejectAll,
  sessionCookie,
  submit,
  test,
} from "./support.ts";

/**
 * PLAN Phase 9.5. Each test shows the loss on the broken install first, then the fix, and reads the loss and
 * the fix from the database, not from the page.
 */

const query = (click: { gclid: string; fbclid: string }) =>
  `?gclid=${click.gclid}&fbclid=${click.fbclid}`;

/** A new visitor: no consent answer, no stored click, no session. */
const newVisitor = (page: Page) => page.context().clearCookies();

const NOTHING_TO_SEND = { google: "no_click_id", meta: "no_click_id" };
/** With the click and consent: Meta may send, Google waits for the 6-hour click age. */
const SENDABLE = { google: "click_too_recent", meta: "send" };

test("a redirect that drops the query string loses the click", async ({ page, db }) => {
  const click = clickIds();
  const visit = async (mode: string) => {
    await newVisitor(page);
    await page.goto(`/go/${mode}${query(click)}`);
    await acceptAll(page);
    await fillForm(page);
    const { eventId } = await submit(page);
    return leadByEvent(db, eventId);
  };

  await test.step("loss", async () => {
    const lead = await visit("broken");
    expect(new URL(page.url()).search).toBe("");
    expect(field(lead, "gclid")).toBeUndefined();
    expect(decisions(lead)).toEqual(NOTHING_TO_SEND);
  });
  await test.step("fix", async () => {
    const lead = await visit("fixed");
    expect(field(lead, "gclid")).toBe(click.gclid);
    expect(field(lead, "fbclid")).toBe(click.fbclid);
    expect(decisions(lead)).toEqual(SENDABLE);
  });
});

test("a single-page app that starts tracking late loses the click", async ({ page, db }) => {
  const click = clickIds();
  const visit = async (mode: string) => {
    await newVisitor(page);
    await page.goto(`/scenarios/late-tracking/${mode}${query(click)}`);
    await acceptAll(page);
    // The router has already rewritten the address.
    expect(new URL(page.url()).search).toBe("");
    // The form is added after tracking started, and gets its hidden fields anyway.
    await expect(page.locator("form")).toHaveCount(0);
    await page.getByRole("button", { name: "Request a demo" }).click();
    await expect(page.locator('input[type="hidden"][name="consent_ad_storage"]')).toHaveValue(
      "granted",
    );
    await fillForm(page);
    const { eventId } = await submit(page);
    return leadByEvent(db, eventId);
  };

  await test.step("loss", async () => {
    const lead = await visit("broken");
    expect(field(lead, "gclid")).toBeUndefined();
    expect(decisions(lead)).toEqual(NOTHING_TO_SEND);
  });
  await test.step("fix", async () => {
    const lead = await visit("fixed");
    expect(field(lead, "gclid")).toBe(click.gclid);
    expect(decisions(lead)).toEqual(SENDABLE);
  });
});

test("a custom fetch submit that drops the hidden fields loses the click", async ({ page, db }) => {
  const click = clickIds();
  const visit = async (mode: string) => {
    await newVisitor(page);
    await page.goto(`/scenarios/custom-fetch/${mode}${query(click)}`);
    await acceptAll(page);
    await sessionCookie(page);
    // The fields were filled in both modes: the broken page just doesn't send them.
    await expect(page.locator('input[name="gclid"]')).toHaveValue(click.gclid);
    await fillForm(page);
    const { eventId } = await submit(page);
    return leadByEvent(db, eventId);
  };

  await test.step("loss", async () => {
    const lead = await visit("broken");
    expect(field(lead, "gclid")).toBeUndefined();
    // Not even the session handle left, so the session's copy of the click can't be found either.
    expect(lead?.sessionId).toBeNull();
    expect(decisions(lead)).toEqual(NOTHING_TO_SEND);
  });
  await test.step("fix", async () => {
    const lead = await visit("fixed");
    expect(field(lead, "gclid")).toBe(click.gclid);
    expect(lead?.sessionId).not.toBeNull();
    expect(decisions(lead)).toEqual(SENDABLE);
  });
});

test("a second domain without link decoration loses the click", async ({ page, db }) => {
  const click = clickIds();
  const visit = async (mode: string) => {
    await newVisitor(page);
    await page.goto(`/scenarios/second-domain/${mode}${query(click)}`);
    await acceptAll(page);
    const sessionId = await sessionCookie(page);
    await page.getByRole("link", { name: "Book a demo" }).click();
    await page.waitForURL(`${BOOKING_ORIGIN}/**`);
    const arrived = new URL(page.url());
    await acceptAll(page);
    await fillForm(page);
    const { eventId } = await submit(page, "Request a time");
    return { lead: await leadByEvent(db, eventId), arrived, sessionId };
  };

  await test.step("loss", async () => {
    const { lead, arrived, sessionId } = await visit("broken");
    expect(arrived.search).toBe("");
    expect(field(lead, "gclid")).toBeUndefined();
    expect(lead?.sessionId).not.toBe(sessionId);
    expect(decisions(lead)).toEqual(NOTHING_TO_SEND);
  });
  await test.step("fix", async () => {
    const { lead, arrived, sessionId } = await visit("fixed");
    expect(arrived.searchParams.get("gclid")).toBe(click.gclid);
    expect(field(lead, "gclid")).toBe(click.gclid);
    expect(lead?.sessionId).toBe(sessionId);
    expect(decisions(lead)).toEqual(SENDABLE);
  });
});

test("consent: an unwired banner loses the answer; a rejection loses no lead", async ({
  page,
  db,
}) => {
  const click = clickIds();
  const visit = async (mode: string, answer: (page: Page) => Promise<void>) => {
    await newVisitor(page);
    await page.goto(`/scenarios/consent/${mode}${query(click)}`);
    await answer(page);
    if (mode === "fixed") {
      await expect(page.locator('input[name="consent_ad_storage"]')).not.toHaveValue("unspecified");
    }
    await fillForm(page);
    const { eventId } = await submit(page);
    return leadByEvent(db, eventId);
  };

  await test.step("loss: accepted, but recorded as unanswered", async () => {
    const lead = await visit("broken", acceptAll);
    expect(lead?.consentRecords).toMatchObject([{ adUserData: "unspecified" }]);
    expect(lead?.sessionId).toBeNull();
    // Unanswered keeps no click ID either, so that is what withholds it.
    expect(field(lead, "gclid")).toBeUndefined();
    expect(decisions(lead)).toEqual(NOTHING_TO_SEND);
  });
  await test.step("fix: accepted and recorded", async () => {
    const lead = await visit("fixed", acceptAll);
    expect(lead?.consentRecords).toMatchObject([{ adUserData: "granted" }]);
    expect(decisions(lead)).toEqual(SENDABLE);
  });
  await test.step("policy: rejected, the lead and its event are recorded and withheld", async () => {
    const lead = await visit("fixed", rejectAll);
    expect(lead?.consentRecords).toMatchObject([{ adUserData: "denied", adStorage: "denied" }]);
    expect(lead?.sessionId).toBeNull();
    expect(lead?.conversionEvents).toHaveLength(1);
    // The form carried the click ID; the server kept none of it.
    expect(field(lead, "gclid")).toBeUndefined();
    expect(field(lead, "fbclid")).toBeUndefined();
    expect(decisions(lead)).toEqual({
      google: "click_ids_not_kept",
      meta: "click_ids_not_kept",
    });
  });
});

test("Global Privacy Control: ignored it is lost; detected it is honoured", async ({
  page,
  db,
}) => {
  // Only the JavaScript property is set here. A real browser also sends `Sec-GPC: 1`, which the server
  // reads on its own (apps/web/test/lead.test.ts).
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true });
  });
  const click = clickIds();
  const visit = async (mode: string) => {
    await newVisitor(page);
    await page.goto(`/scenarios/gpc/${mode}${query(click)}`);
    await acceptAll(page);
    await expect(page.locator('input[name="consent_ad_storage"]')).toHaveValue("granted");
    await fillForm(page);
    const { eventId } = await submit(page);
    return leadByEvent(db, eventId);
  };

  await test.step("loss", async () => {
    const lead = await visit("broken");
    expect(lead?.consentRecords).toMatchObject([{ gpc: false, adPersonalization: "granted" }]);
    expect(decisions(lead).meta).toBe("send");
  });
  await test.step("fix", async () => {
    const lead = await visit("fixed");
    expect(lead?.consentRecords).toMatchObject([{ gpc: true, adPersonalization: "denied" }]);
    expect(field(lead, "gclid")).toBeUndefined();
    expect(decisions(lead).meta).toBe("click_ids_not_kept");
  });
});

test("an ad-blocked pixel: only the server's record keeps the conversion", async ({ page, db }) => {
  const blocked: string[] = [];
  await page.route("**/scenarios/pixel-stub**", (route) => {
    blocked.push(new URL(route.request().url()).searchParams.get("eid") ?? "");
    return route.abort("blockedbyclient");
  });
  const click = clickIds();
  const visit = async (mode: string) => {
    await newVisitor(page);
    await page.goto(`/scenarios/pixel/${mode}${query(click)}`);
    await acceptAll(page);
    const email = await fillForm(page);
    const answer = await submit(page);
    await expect.poll(() => blocked).toContain(answer.eventId);
    return { ...answer, email };
  };
  const eventOf = (eventId: string) => db.conversionEvent.findUnique({ where: { eventId } });

  await test.step("loss: the pixel was the only record", async () => {
    const { status, eventId, email } = await visit("broken");
    expect(status).toBe("pixel_only");
    expect(await eventOf(eventId)).toBeNull();
    expect(await leadByEmail(db, email)).toBeNull();
  });
  await test.step("fix: a ConversionEvent holds the browser event ID", async () => {
    const { status, eventId } = await visit("fixed");
    expect(status).toBe("recorded");
    expect(await eventOf(eventId)).toMatchObject({
      eventId,
      action: "lead",
      recordedBy: "website",
    });
  });
});
