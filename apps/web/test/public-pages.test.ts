import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { redactText } from "@repo/core";
import { describe, expect, it } from "vitest";
import recordedRun from "../lib/lead/recorded-run.json" with { type: "json" };
import { config } from "../proxy.ts";

// A public page shows no row from the database, so no personal data. Checked on the source, so a new page
// can't reach the database without the passcode. The one exception, /status, shows counts only:
// test/status.test.ts holds that.
const app = path.resolve(import.meta.dirname, "../app");
const pages = readdirSync(app, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith("page.tsx"))
  .map((file) => ({
    file,
    route: `/${path.dirname(file)}`,
    source: readFileSync(path.join(app, file), "utf8"),
  }));
const readsDatabase = pages.filter((page) => /lib\/db\.ts|@repo\/db/.test(page.source));

const behindPasscode = readsDatabase.filter((page) => page.route !== "/status");

describe("pages that read the database", () => {
  it("are the four console pages and the counts-only status page", () => {
    expect(readsDatabase.map((page) => page.route).sort()).toEqual([
      "/console/approvals",
      "/console/corrections",
      "/console/deliveries/[id]",
      "/console/dlq",
      "/status",
    ]);
  });

  it.each(behindPasscode)("$route asks for the passcode, in the proxy and on the page", (page) => {
    expect(page.source).toContain("await requireAdmin();");
    const base = page.route.replace("/[id]", "");
    expect(config.matcher.some((matcher) => matcher.replace("/:path*", "") === base)).toBe(true);
  });
});

describe("the recorded run a visitor sees after the daily cap", () => {
  it("has no email, phone, IP address, click ID or token", () => {
    const text = JSON.stringify(recordedRun);
    expect(redactText(text)).toBe(text);
  });
});
