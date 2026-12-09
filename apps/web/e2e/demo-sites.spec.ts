import {
  acceptAll,
  BOOKING_ORIGIN,
  clickIds,
  dataLayer,
  decisions,
  expect,
  field,
  fillForm,
  leadByEvent,
  rejectAll,
  sessionCookie,
  submit,
  test,
} from "./support.ts";

test("the click ID survives the whole trip: landing, session, form, lead, conversion event", async ({
  page,
  db,
}) => {
  const click = clickIds();
  // Microsoft's and TikTok's, mixed case too.
  const more = { msclkid: `Ms_${click.gclid}`, ttclid: `E.C.P.${click.fbclid}` };
  await page.goto(
    `/sites/saas?gclid=${click.gclid}&fbclid=${click.fbclid}&utm_source=newsletter&${new URLSearchParams(more)}`,
  );
  await acceptAll(page);
  const sessionId = await sessionCookie(page);
  await fillForm(page);
  const { status, eventId } = await submit(page);
  expect(status).toBe("recorded");

  const lead = await leadByEvent(db, eventId);
  expect(lead?.sessionId).toBe(sessionId);
  expect(field(lead, "gclid")).toBe(click.gclid);
  expect(field(lead, "fbclid")).toBe(click.fbclid);
  expect(field(lead, "utm_source")).toBe("newsletter");
  const session = await db.attributionSession.findUnique({ where: { id: sessionId } });
  expect(session).toMatchObject({ gclid: click.gclid, fbclid: click.fbclid, ...more });
  expect(field(lead, "msclkid")).toBe(more.msclkid);
  expect(field(lead, "ttclid")).toBe(more.ttclid);
  expect(lead?.consentRecords).toMatchObject([{ adUserData: "granted", gpc: false }]);
  // Email and phone, hashed by Google's, Meta's and TikTok's rules.
  expect(lead?.identifiers.length).toBe(6);
  expect(lead?.conversionEvents).toMatchObject([
    { eventId, action: "lead", recordedBy: "website", tier: "secondary" },
  ]);
  // Google and Microsoft wait for the click to be some hours old; Meta and TikTok may send.
  expect(decisions(lead)).toEqual({ google: "click_too_recent", meta: "send" });
  expect(lead?.conversionEvents[0]?.routingDecision).toMatchObject({
    microsoft: { outcome: "wait", reason: "click_too_recent" },
    tiktok: { outcome: "send" },
  });

  const granted = {
    ad_storage: "granted",
    analytics_storage: "granted",
    ad_user_data: "granted",
    ad_personalization: "granted",
  };
  const layer = await dataLayer(page);
  // Deterministic: exactly these, in this order, and no form value anywhere.
  expect(layer).toEqual([
    [
      "consent",
      "default",
      {
        ad_storage: "denied",
        analytics_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied",
        wait_for_update: 500,
      },
    ],
    { event: "llp.page_view", site_key: "saas", page_path: "/sites/saas" },
    ["consent", "update", granted],
    { event: "llp.consent", site_key: "saas", ...granted, gpc: false },
    { event: "llp.lead_submit", site_key: "saas", form_id: "contact", event_id: eventId },
    {
      event: "llp.lead_accepted",
      site_key: "saas",
      form_id: "contact",
      event_id: eventId,
      meta_pixel_allowed: true,
    },
  ]);
});

test("the stored answer is applied on the next page, and the cookie brings the click ID back", async ({
  page,
  db,
}) => {
  const click = clickIds();
  await page.goto(`/sites/saas?gclid=${click.gclid}`);
  await acceptAll(page);
  const sessionId = await sessionCookie(page);
  await page.goto("/sites/saas");
  await expect(page.locator('input[type="hidden"][name="gclid"]')).toHaveValue(click.gclid);
  await expect(page.getByRole("button", { name: "Accept all" })).toBeHidden();
  await fillForm(page);
  const { eventId } = await submit(page);
  const lead = await leadByEvent(db, eventId);
  expect(field(lead, "gclid")).toBe(click.gclid);
  expect(lead?.sessionId).toBe(sessionId);
});

test("nothing is stored on the device before the visitor answers, or after a rejection", async ({
  page,
}) => {
  const calls: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/collect")) calls.push(request.url());
  });
  await page.goto(`/sites/saas?gclid=${clickIds().gclid}`);
  await expect(page.getByRole("button", { name: "Accept all" })).toBeVisible();
  const ours = async () =>
    (await page.context().cookies()).filter((c) => /^llp_(sid|attr)_/.test(c.name));
  expect(await ours()).toEqual([]);
  await rejectAll(page);
  await expect(page.locator('input[name="consent_ad_storage"]')).toHaveValue("denied");
  expect(await ours()).toEqual([]);
  expect(calls).toEqual([]);
});

test("Global Privacy Control keeps no attribution cookie and decorates no link", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true });
  });
  await page.goto(`/sites/saas?gclid=${clickIds().gclid}`);
  await acceptAll(page);
  // The visit still gets its session; only the advertising parts are refused.
  await sessionCookie(page);
  const names = (await page.context().cookies()).map((c) => c.name);
  expect(names.filter((n) => n.startsWith("llp_attr_"))).toEqual([]);
  await page.getByRole("link", { name: "Book a demo" }).click();
  await page.waitForURL(`${BOOKING_ORIGIN}/sites/saas/book**`);
  expect(new URL(page.url()).search).toBe("");
});

test("withdrawing consent deletes the cookies and reaches the session's record", async ({
  page,
  db,
}) => {
  await page.goto(`/sites/saas?gclid=${clickIds().gclid}`);
  await acceptAll(page);
  const sessionId = await sessionCookie(page);
  await page.getByRole("button", { name: "Cookie choices" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reject all" }).click();
  await expect
    .poll(async () =>
      (await db.consentRecord.findMany({ where: { sessionId }, orderBy: { id: "asc" } })).map(
        (record) => record.adUserData,
      ),
    )
    .toEqual(["granted", "denied"]);
  const ours = (await page.context().cookies()).filter((c) => /^llp_(sid|attr)_/.test(c.name));
  expect(ours).toEqual([]);
  await expect(page.locator('input[name="consent_ad_storage"]')).toHaveValue("denied");
});

test("the booking page on the second domain gets the click and the session by link decoration", async ({
  page,
  db,
}) => {
  const click = clickIds();
  await page.goto(`/sites/saas?gclid=${click.gclid}`);
  await acceptAll(page);
  const sessionId = await sessionCookie(page);
  await page.getByRole("link", { name: "Book a demo" }).click();
  await page.waitForURL(`${BOOKING_ORIGIN}/sites/saas/book?**`);
  expect(new URL(page.url()).searchParams.get("gclid")).toBe(click.gclid);
  expect(new URL(page.url()).searchParams.get("llp_sid")).toBe(sessionId);
  // Cookies don't cross domains, so the booking domain asks again.
  await acceptAll(page);
  expect(await sessionCookie(page)).toBe(sessionId);
  await fillForm(page);
  const { eventId } = await submit(page, "Request a time");
  const lead = await leadByEvent(db, eventId);
  expect(field(lead, "gclid")).toBe(click.gclid);
  expect(lead?.sessionId).toBe(sessionId);
});

test("the sensitive site asks for no free text and never allows the Pixel", async ({
  page,
  db,
}) => {
  await page.goto(`/sites/rehab?fbclid=${clickIds().fbclid}`);
  await acceptAll(page);
  await expect(page.getByLabel("What do you need?")).toHaveCount(0);
  await fillForm(page);
  const { eventId } = await submit(page);
  const lead = await leadByEvent(db, eventId);
  expect(lead?.message).toBeNull();
  expect(decisions(lead).meta).toBe("sensitive_website_event");
  expect(await dataLayer(page)).toContainEqual({
    event: "llp.lead_accepted",
    site_key: "rehab",
    form_id: "contact",
    event_id: eventId,
    meta_pixel_allowed: false,
  });
});

test("past the daily cap the form shows what the server says is a recorded run", async ({
  page,
}) => {
  // A UI test: the server's answer is replaced here. The cap itself is tested against the database.
  await page.route("**/api/lead", (route) =>
    route.fulfill({
      json: { status: "daily_cap", daily_cap: 20, recorded_run: { marker: "stub-recorded-run" } },
    }),
  );
  await page.goto("/sites/saas");
  await rejectAll(page);
  await fillForm(page);
  expect((await submit(page)).status).toBe("daily_cap");
  await expect(page.getByRole("status")).toContainText("Nothing was stored");
  await expect(page.getByRole("status")).toContainText("stub-recorded-run");
});
