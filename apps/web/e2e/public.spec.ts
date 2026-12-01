import { acceptAll, expect, leadByEvent, rejectAll, test } from "./support.ts";

test("one press makes a synthetic lead and sends it through the real form", async ({
  page,
  db,
}) => {
  for (const path of ["/sites/saas", "/sites/rehab"]) {
    await page.goto(path);
    await (path.endsWith("rehab") ? rejectAll(page) : acceptAll(page));
    await page.getByRole("button", { name: "Generate a test lead" }).click();
    const answer = page.getByRole("status");
    await expect(answer).toHaveAttribute("data-status", "recorded");
    const lead = await leadByEvent(db, (await answer.getAttribute("data-event-id")) ?? "");
    expect(lead?.email).toMatch(/^test\.lead\.[a-z0-9]+@example\.com$/);
    expect(lead?.phone).toMatch(/^\+1 201-555-01\d\d$/);
    // The sensitive site's form has no free text, so none was sent.
    expect(Boolean(lead?.message)).toBe(path.endsWith("saas"));
  }
});

test("the overview leads to the status page, which needs no passcode and fits a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  for (const path of ["/", "/status"]) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
  await expect(page.getByRole("heading", { name: "Queue depth now" })).toBeVisible();
  await page.getByRole("link", { name: "Overview" }).click();
  await expect(page.getByRole("heading", { name: "Honest limits" })).toBeVisible();
});
