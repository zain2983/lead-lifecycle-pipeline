import type { Page } from "@playwright/test";
import { signTypeform } from "../lib/typeform/signature.ts";
import { TYPEFORM_TEST_SECRET } from "../playwright.config.ts";
import { typeformDelivery } from "../test/typeform-fixture.ts";
import {
  acceptAll,
  clickIds,
  dataLayer,
  decisions,
  expect,
  rejectAll,
  sessionCookie,
  test,
} from "./support.ts";

/**
 * An embedded Typeform (docs/adr/0020-typeform.md), with a local stand-in for Typeform's script. The test
 * plays Typeform's part: it takes what the stand-in collected, builds a delivery in the documented shape,
 * signs it and posts it to the webhook. Nothing here shows that Typeform behaves this way.
 */

interface Submission {
  formId: string;
  responseId: string;
  hidden: Record<string, string>;
  answers: { first_name: string; email: string };
  landedAt: string;
}

const frame = (page: Page) => page.frameLocator('iframe[title="Typeform stand-in"]');
const embed = (page: Page) => page.locator("[data-tf-widget]");

async function answerAndSubmit(page: Page) {
  const email = `e2e.typeform.${Date.now()}@example.com`;
  await frame(page).getByLabel("First name").fill("Browser");
  await frame(page).getByLabel("Email").fill(email);
  await frame(page).getByRole("button", { name: "Submit" }).click();
  await expect(frame(page).getByText("Thank you.")).toBeVisible();
  return page.evaluate(
    () =>
      (window as unknown as { fakeTypeformSubmissions: Submission[] }).fakeTypeformSubmissions.at(
        -1,
      ) as Submission,
  );
}

async function deliver(page: Page, sent: Submission) {
  const body = JSON.stringify(
    typeformDelivery({
      formId: sent.formId,
      token: sent.responseId,
      email: sent.answers.email,
      firstName: sent.answers.first_name,
      hidden: sent.hidden,
      landedAt: new Date(sent.landedAt),
      // Typeform's times lose the milliseconds; the server clamps a later one to its own clock.
      submittedAt: new Date(Date.now() + 2_000),
    }),
  );
  const answer = await page.request.post("/api/webhooks/typeform", {
    data: Buffer.from(body),
    headers: {
      "content-type": "application/json",
      "typeform-signature": signTypeform(body, TYPEFORM_TEST_SECRET),
    },
  });
  expect(await answer.json()).toMatchObject({ ok: true, outcome: "recorded" });
}

test("an embedded Typeform: without hidden fields the click is lost", async ({ page, db }) => {
  const click = clickIds();
  const visit = async (mode: string) => {
    await page.context().clearCookies();
    await page.goto(`/scenarios/typeform/${mode}?gclid=${click.gclid}&fbclid=${click.fbclid}`);
    await expect(frame(page).getByLabel("Email")).toBeVisible();
    // The banner is answered after the frame was built: capture has it built again.
    await acceptAll(page);
    const sessionId = await sessionCookie(page);
    if (mode === "fixed") {
      await expect(embed(page)).toHaveAttribute("data-tf-hidden", new RegExp(sessionId));
    }
    const sent = await answerAndSubmit(page);
    await deliver(page, sent);
    const lead = await db.lead.findFirst({
      where: { email: sent.answers.email },
      include: { consentRecords: true, conversionEvents: true },
    });
    return { lead, sent, sessionId };
  };
  const stored = (lead: { submission: unknown } | null) =>
    lead?.submission as Record<string, unknown>;

  await test.step("loss", async () => {
    const { lead, sent } = await visit("broken");
    expect(sent.hidden).toEqual({});
    expect(stored(lead).gclid).toBeUndefined();
    expect(lead?.sessionId).toBeNull();
    expect(decisions(lead)).toEqual({ google: "no_click_id", meta: "no_click_id" });
  });
  await test.step("fix", async () => {
    const { lead, sent, sessionId } = await visit("fixed");
    expect(stored(lead).gclid).toBe(click.gclid);
    expect(stored(lead).fbclid).toBe(click.fbclid);
    expect(lead?.sessionId).toBe(sessionId);
    expect(lead?.consentRecords).toMatchObject([{ adUserData: "granted" }]);
    expect(decisions(lead)).toEqual({ google: "click_too_recent", meta: "send" });
    // The page's event ID is the conversion's, and the one the tags were told at submit.
    expect(lead?.browserEventId).toBe(sent.hidden.event_id);
    expect(await dataLayer(page)).toContainEqual(
      expect.objectContaining({ event: "llp.lead_submit", event_id: sent.hidden.event_id }),
    );
  });
});

test("an embedded Typeform: no ad identifier leaves without consent, and answers are kept", async ({
  page,
}) => {
  const click = clickIds();
  await page.goto(`/scenarios/typeform/fixed?gclid=${click.gclid}&utm_source=ads`);
  await expect(embed(page)).toHaveAttribute("data-tf-hidden", /utm_source=ads/);
  await expect(embed(page)).not.toHaveAttribute("data-tf-hidden", new RegExp(click.gclid));
  await acceptAll(page);
  await expect(embed(page)).toHaveAttribute("data-tf-hidden", new RegExp(click.gclid));
  // Once the visitor is in the form, a change of consent doesn't rebuild it.
  await frame(page).getByLabel("First name").fill("Halfway");
  await page.getByRole("button", { name: "Cookie choices" }).click();
  await rejectAll(page);
  await expect(embed(page)).not.toHaveAttribute("data-tf-hidden", new RegExp(click.gclid));
  await expect(frame(page).getByLabel("First name")).toHaveValue("Halfway");
});
