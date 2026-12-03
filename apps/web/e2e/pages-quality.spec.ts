import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./support.ts";

/** The pages a visitor opens first. The demo sites also show the consent banner. */
const PAGES = [
  "/",
  "/case-studies/agent",
  "/case-studies/conversions",
  "/status",
  "/privacy",
  "/sites/saas",
  "/sites/rehab",
];

for (const path of PAGES) {
  test(`axe: ${path} has no serious or critical violation`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    // The consent banner and the form mount on the client.
    await page.waitForLoadState("networkidle");
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
      .analyze();
    const blocking = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(
      blocking.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target) })),
    ).toEqual([]);
  });
}

for (const path of ["/sites/saas", "/sites/rehab"]) {
  test(`keyboard: the consent banner and the test-lead button are reachable on ${path}`, async ({
    page,
  }) => {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    // The buttons are disabled (and so skipped by Tab) until Turnstile has given a token.
    await expect(page.getByRole("button", { name: "Generate a test lead" })).toBeEnabled();
    // The banner holds focus until an answer is given: Tab reaches both answers, then Enter answers.
    const focused = () =>
      page.evaluate(() => (document.activeElement?.textContent ?? "").trim().slice(0, 40));
    const reached: string[] = [];
    for (let i = 0; i < 6 && !reached.includes("Reject all"); i++) {
      await page.keyboard.press("Tab");
      reached.push(await focused());
    }
    expect(reached).toEqual(expect.arrayContaining(["Accept all", "Reject all"]));
    await page.keyboard.press("Enter");
    await expect(page.locator("#cc-main .cm")).toBeHidden();
    // After the answer, the page's own controls come in order and the test-lead button is among them.
    const afterwards: string[] = [];
    for (let i = 0; i < 30 && !afterwards.includes("Generate a test lead"); i++) {
      await page.keyboard.press("Tab");
      afterwards.push(await focused());
    }
    expect(afterwards).toContain("Generate a test lead");
  });
}

const VIEWPORTS = [
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
];

for (const viewport of VIEWPORTS) {
  for (const path of PAGES) {
    test(`${viewport.width}px: ${path} has no page-wide scroll, big tap targets, scrolling tables`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, "horizontal overflow of the page").toBeLessThanOrEqual(0);

      // Buttons, form fields and links that stand on their own must be 44 px high and wide. A link inside a
      // sentence is exempt (WCAG 2.5.8's inline exception).
      const small = await page.evaluate(() => {
        const out: string[] = [];
        const selector = "button, a[href], input:not([type=hidden]), select, textarea";
        for (const el of document.querySelectorAll<HTMLElement>(selector)) {
          const box = el.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) continue;
          if (el.tagName === "A" && getComputedStyle(el).display === "inline") {
            const text = (el.parentElement?.textContent ?? "").trim();
            if (text.length > (el.textContent ?? "").trim().length + 3) continue;
          }
          if (box.height < 44 || box.width < 44) {
            const name = (el.textContent ?? "").trim().slice(0, 30);
            out.push(
              `${el.tagName.toLowerCase()} "${name}" ${Math.round(box.width)}x${Math.round(box.height)}`,
            );
          }
        }
        return out;
      });
      expect(small).toEqual([]);

      // A table wider than the screen must scroll inside its own box, never the page.
      const tables = await page.evaluate(() =>
        [...document.querySelectorAll("table")].flatMap((table) => {
          const wrapper = table.parentElement;
          const fits = table.getBoundingClientRect().width <= window.innerWidth + 0.5;
          const scrolls = wrapper
            ? ["auto", "scroll"].includes(getComputedStyle(wrapper).overflowX)
            : false;
          return fits || scrolls ? [] : [table.textContent?.slice(0, 30) ?? "table"];
        }),
      );
      expect(tables).toEqual([]);
    });
  }
}
