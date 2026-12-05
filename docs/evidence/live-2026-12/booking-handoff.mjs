// Live check of the booking hand-off: a synthetic click ID lands on the main demo site, the
// visitor accepts, follows "Book a demo" to the second domain, and the click ID and session survive. No form is sent.
import { createRequire } from "node:module";

const repo = new URL("../../..", import.meta.url).pathname;
const require = createRequire(`${repo}/apps/web/package.json`);
const { chromium } = require("@playwright/test");

const MAIN = "https://lead-lifecycle-pipeline.vercel.app";
const BOOKING = "https://lead-lifecycle-pipeline-booking.vercel.app";
const gclid = `TEST-xdomain-${Date.now()}`;
const out = [];
const check = (name, ok, detail = "") =>
  out.push(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);

const browser = await chromium.launch();
const page = await browser.newPage();
const consoleErrors = [];
page.on("console", (m) => {
  if (m.type() === "error" || /turnstile/i.test(m.text()))
    consoleErrors.push(`${new URL(page.url()).host} ${m.text().slice(0, 160)}`);
});
const sid = async () => {
  const host = new URL(page.url()).hostname;
  for (let i = 0; i < 20; i++) {
    const c = (await page.context().cookies()).find(
      (k) => k.name === "llp_sid_saas" && k.domain === host,
    );
    if (c?.value) return c.value;
    await page.waitForTimeout(500);
  }
  const names = (await page.context().cookies())
    .map((k) => `${k.name}@${k.domain}`)
    .filter((n) => n.startsWith("llp"));
  out.push(`  (no llp_sid_saas on ${host}; llp cookies: ${names.join(", ") || "none"})`);
  return undefined;
};

await page.goto(`${MAIN}/sites/saas?gclid=${gclid}`);
await page.getByRole("button", { name: "Accept all" }).click();
await page.waitForTimeout(1500);
const mainSid = await sid();
check("main site sets a session after consent", Boolean(mainSid));

await page.getByRole("link", { name: "Book a demo" }).click();
await page.waitForURL(`${BOOKING}/sites/saas/book?**`, { timeout: 20000 });
const url = new URL(page.url());
check("link goes to the booking domain", url.origin === BOOKING, url.origin);
check("gclid carried in the link", url.searchParams.get("gclid") === gclid);
check(
  "session carried in the link",
  Boolean(mainSid) && url.searchParams.get("llp_sid") === mainSid,
  `param ${url.searchParams.get("llp_sid") ? "present" : "absent"}`,
);

await page.getByRole("button", { name: "Accept all" }).click();
await page.waitForTimeout(1500);
const bookSid = await sid();
check("booking domain keeps the same session", Boolean(mainSid) && bookSid === mainSid);
check(
  "hidden gclid field filled on the booking page",
  (await page.locator('input[type="hidden"][name="gclid"]').inputValue()) === gclid,
);

await page.waitForTimeout(6000);
const frames = page.frames().filter((f) => f.url().includes("challenges.cloudflare.com"));
check(
  "Turnstile widget loads on the booking domain",
  frames.length > 0,
  `${frames.length} frame(s)`,
);
const tsErr = consoleErrors.filter((e) => /turnstile|110200|110100/i.test(e));
check("no Turnstile hostname error", tsErr.length === 0, tsErr.join(" | "));

console.log(out.join("\n"));
console.log(`other console errors: ${consoleErrors.length}`);
for (const e of consoleErrors.slice(0, 5)) console.log(`  ${e}`);
await browser.close();
