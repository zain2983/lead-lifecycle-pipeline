// Screenshot of one trace in the local Jaeger UI (docs/evidence/otel). Usage: tsx scripts/trace-screenshot.ts <traceId> <out.png>
import { chromium } from "@playwright/test";

const [traceId, out] = process.argv.slice(2);
if (!traceId || !out) throw new Error("usage: trace-screenshot.ts <traceId> <out.png>");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  await page.goto(`http://localhost:16686/trace/${traceId}`);
  await page.getByText("route webhook").first().waitFor();
  await page.screenshot({ path: out });
} finally {
  await browser.close();
}
