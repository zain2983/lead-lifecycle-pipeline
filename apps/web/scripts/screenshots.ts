// pnpm --filter @repo/web screenshots
//
// Writes docs/images/ from the app running on http://localhost:3100 (pnpm build && pnpm start, or pnpm dev) on a
// LOCAL database filled by `pnpm demo:seed`, with Cloudflare's Turnstile dummy keys. Needs ffmpeg for the GIF.
// The browser may reach this app and Turnstile; every other request is aborted.
//
// `demo:seed` writes today's leads and uses up the form's cap of 20 a day, so start the web app with a higher one:
// LEAD_DAILY_CAP=1000 pnpm start
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Page } from "@playwright/test";

const APP = "http://localhost:3100";
const root = path.resolve(import.meta.dirname, "../../..");
const images = path.join(root, "docs/images");
const frames = mkdtempSync(path.join(tmpdir(), "llp-frames-"));
const REPORT = "docs/evidence/phase-13/01-seeded-month.md";
mkdirSync(images, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 900, height: 760 },
  colorScheme: "light",
});
await context.route("**/*", (route) =>
  ["localhost", "127.0.0.1", "challenges.cloudflare.com"].includes(
    new URL(route.request().url()).hostname,
  )
    ? route.fallback()
    : route.abort(),
);
// As in the browser tests (e2e/support.ts): a picture of a page the Content-Security-Policy broke isn't kept.
const blocked: string[] = [];
await context.addInitScript(() => {
  if (location.hostname !== "localhost") return;
  document.addEventListener("securitypolicyviolation", (event) =>
    console.error(`CSP-VIOLATION ${event.violatedDirective} ${event.blockedURI}`),
  );
});
context.on("console", (message) => {
  if (message.text().startsWith("CSP-VIOLATION")) blocked.push(message.text());
});
const page = await context.newPage();

let frame = 0;
const addFrame = () => page.screenshot({ path: path.join(frames, `${++frame}.png`) });
const shot = (name: string, target: Page = page) =>
  target.screenshot({ path: path.join(images, `${name}.png`) });
const open = async (route: string) => {
  const response = await page.goto(`${APP}${route}`, { waitUntil: "networkidle" });
  if (!response?.ok()) throw new Error(`${route} answered ${response?.status()}`);
};
const generate = page.getByRole("button", { name: "Generate a test lead" });

await open("/sites/saas?gclid=synthetic-readme-gclid&fbclid=SyntheticReadmeFbclid");
await page.getByRole("button", { name: "Accept all" }).waitFor();
await generate.waitFor();
await shot("demo-site-consent");
await addFrame();
await page.getByRole("button", { name: "Accept all" }).click();
await page.locator("button:enabled", { hasText: "Generate a test lead" }).waitFor();
await generate.scrollIntoViewIfNeeded();
await addFrame();
await generate.click();
const answer = page.getByRole("status");
await answer.waitFor();
if ((await answer.getAttribute("data-status")) !== "recorded") {
  const status = await answer.getAttribute("data-status");
  throw new Error(
    `the form did not record the test lead (${status}). daily_cap: demo:seed used up today's cap; ` +
      "restart the web app with LEAD_DAILY_CAP=1000",
  );
}
// A new Turnstile token, so the buttons are enabled again.
await page.locator("button:enabled", { hasText: "Generate a test lead" }).waitFor();
await answer.scrollIntoViewIfNeeded();
await shot("form-submission");
await addFrame();

// The status page keeps an answer for 30 seconds, so this is its first visit after the submission.
await open("/status");
await addFrame();
await page.setViewportSize({ width: 900, height: 1500 });
await shot("status");
await page.setViewportSize({ width: 900, height: 760 });
await page.getByRole("heading", { name: "Queue depth now" }).scrollIntoViewIfNeeded();
await addFrame();

await open("/case-studies/agent");
await shot("case-study-agent");
await open("/case-studies/conversions");
await shot("case-study-conversions");

// The reconciliation report is Markdown. This draws the top of the committed file as a plain page.
const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
const inline = (text: string) => escapeHtml(text).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
const blocks = readFileSync(path.join(root, REPORT), "utf8")
  .split(/\n{2,}/)
  .map((block) => {
    const heading = block.match(/^(#{1,3}) (.*)$/);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      return `<h${level}>${inline(heading[2] ?? "")}</h${level}>`;
    }
    if (!block.startsWith("|")) return `<p>${inline(block)}</p>`;
    const rows = block
      .split("\n")
      .filter((line) => !/^\|[\s|-]+$/.test(line))
      .map((line) => line.split("|").slice(1, -1));
    return `<table>${rows
      .map((cells) => `<tr>${cells.map((cell) => `<td>${inline(cell.trim())}</td>`).join("")}</tr>`)
      .join("")}</table>`;
  });
const report = await browser.newPage({ viewport: { width: 1000, height: 760 } });
await report.setContent(
  `<style>body{font:13px system-ui;margin:24px}table{border-collapse:collapse}
   td{border-bottom:1px solid #ddd;padding:3px 8px 3px 0;vertical-align:top}small{color:#555}</style>
   <small>Rendering of ${REPORT} (simulated month, in-process fakes)</small>${blocks.join("")}`,
);
await shot("reconciliation-report", report);
await browser.close();
if (blocked.length > 0) throw new Error(`blocked by the policy:\n${blocked.join("\n")}`);

const gif = path.join(images, "end-to-end.gif");
execFileSync("ffmpeg", [
  "-loglevel",
  "error",
  "-y",
  "-framerate",
  "1/2",
  "-i",
  path.join(frames, "%d.png"),
  "-vf",
  "scale=720:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse",
  "-loop",
  "0",
  gif,
]);
rmSync(frames, { recursive: true });
for (const file of readdirSync(images)) {
  console.log(`${file}  ${Math.round(statSync(path.join(images, file)).size / 1024)} kB`);
}
if (statSync(gif).size > 3 * 1024 * 1024) throw new Error("the GIF is over 3 MB");
