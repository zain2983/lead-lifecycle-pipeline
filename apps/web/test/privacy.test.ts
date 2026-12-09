import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Overview from "../app/page.tsx";
import Privacy, { metadata } from "../app/privacy/page.tsx";
import { SiteFooter } from "../components/site-footer.tsx";

const root = path.resolve(import.meta.dirname, "../../..");
const app = path.resolve(import.meta.dirname, "../app");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const html = renderToStaticMarkup(createElement(Privacy));
const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the privacy page", () => {
  it("has a title and a dated 'last updated' line", () => {
    expect(metadata.title).toBe("Privacy");
    expect(html).toMatch(
      /Last updated: <time dateTime="\d{4}-\d{2}-\d{2}">\d{4}-\d{2}-\d{2}<\/time>/,
    );
  });

  it("makes the five points", () => {
    expect(text).toContain("personal, non-commercial demo project");
    expect(text).toContain("synthetic (made-up) data only");
    expect(text).toContain("a session ID are stored in a database");
    expect(text).toContain("HubSpot test account");
    expect(text).toContain("only by the owner");
    expect(text).toContain("owner’s own Google Ads test account");
    expect(text).toContain("No data is sold.");
    expect(text).toContain("held only by the services that run this demo");
  });

  it("says where the triage assistant sends a lead's text", () => {
    expect(text).toContain("The hosted demo does not run it.");
    expect(text).toContain("Google’s Gemini API");
    expect(text).toContain("until a person approves it");
  });

  it("gives the owner's GitHub profile as the contact, and no email", () => {
    expect(html).toContain('href="https://github.com/zain2983"');
    expect(html).not.toMatch(/mailto:|@[a-z0-9-]+\.[a-z]{2,}/i);
  });

  it("states the cookie lifetime and retention days the code uses", () => {
    expect(read("packages/capture/src/capture.ts")).toContain("COOKIE_SECONDS = 90 * 24 * 60 * 60");
    const retention = read("apps/worker/src/ops/retention.ts");
    expect(retention).toMatch(/visitsWithoutLead: 30,/);
    expect(retention).toMatch(/clickedVisitsWithoutLead: 90,/);
    expect(retention).toMatch(/leadPersonalData: 400,/);
    expect(text).toContain("up to 90 days");
    expect(text).toContain("after 30 days, or 90 days if they carry a click ID");
    expect(text).toContain("older than 400 days");
  });

  it("names the cookie the banner really sets", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal source text of banner.ts
    expect(read("packages/capture/src/banner.ts")).toContain("llp_consent_${siteKey}");
    expect(text).toContain("llp_consent_&lt;site&gt;");
  });
});

describe("the Tag Manager section", () => {
  it("says what loads, when, and that the sensitive site loads none of it", () => {
    expect(text).toContain("Google Tag Manager, Google Analytics and the Meta pixel");
    expect(text).toContain("with every consent setting denied");
    expect(text).toContain("only if you allow analytics");
    expect(text).toContain("only if you allow advertising, send the form");
    expect(text).toContain("same event ID as the one this project’s server sends");
    expect(text).toContain(
      "The sensitive demo site loads neither Tag Manager, Google Analytics nor the Meta pixel",
    );
  });

  it("matches the pages: only the two demo-site pages pass the container, never for a sensitive site", () => {
    const gtm = read("apps/web/lib/gtm.ts");
    expect(gtm).toContain("!site.sensitive && config.gtmContainerId");
    for (const file of ["sites/[site]/page.tsx", "sites/[site]/book/page.tsx"]) {
      expect(readFileSync(path.join(app, file), "utf8")).toContain("gtmOption(site, config)");
    }
  });
});

describe("ad click IDs", () => {
  it("says they are stored only with advertising allowed and no GPC", () => {
    expect(text).toContain("stored only if you allowed advertising and your browser sent no");
    expect(text).toContain("the server drops them, from the stored page addresses too");
    expect(text).toContain("under the same rule, those click IDs and cookie values");
    expect(text).not.toContain("even if you refused advertising");
    expect(read("packages/core/src/routing.ts")).toContain(
      'consent.adStorage === "granted" && !consent.gpc',
    );
  });

  it("says Global Privacy Control stops the browser's cookie and link decoration too", () => {
    expect(text).toContain(
      "With advertising allowed and no Global Privacy Control signal, a second cookie",
    );
    expect(text).toContain("no attribution cookie is kept and no link is decorated");
    expect(read("packages/capture/src/capture.ts")).toContain(
      "const adsGranted = () => choice?.ads === true && !gpc();",
    );
  });
});

describe("what goes to the ad platforms", () => {
  it("says what the server sends Meta, when, and what the sensitive site sends", () => {
    expect(text).toContain("only if advertising was allowed, the lead has a Meta click ID");
    expect(text).toContain("SHA-256 hashes of the email and phone, never the plain text");
    expect(text).toContain("It holds no name, company, message or network address.");
    expect(text).toContain("no identifier but the click value");
    const payload = read("packages/destinations/meta-capi/src/payload.ts");
    expect(payload).toContain("R6: `fbc` and nothing else");
    // The sender passes no IP address.
    expect(read("packages/destinations/delivery/src/deliver.ts")).not.toContain("clientIpAddress");
  });

  it("does not describe Google uploads as happening", () => {
    expect(text).toContain("built but not connected");
    expect(text).toContain("nothing has ever been uploaded");
  });
});

describe("the error-reports section", () => {
  it("lists Sentry among the services that hold data", () => {
    expect(text).toContain("and Sentry (error reports)");
  });

  it("says what a report contains and what it doesn't", () => {
    expect(text).toContain("Error reports");
    expect(text).toContain("stack trace");
    expect(text).toContain("without its query string");
    expect(text).toContain("approximate location");
    expect(text).toContain("no form contents, cookies, request headers or request bodies");
  });

  it("matches how Sentry is configured: every data category off, and no Session Replay", () => {
    const settings = read("packages/telemetry/src/sentry.ts");
    for (const off of [
      "userInfo: false",
      "cookies: false",
      "httpHeaders: false",
      "urlQueryParams: false",
    ]) {
      expect(settings).toContain(off);
    }
    expect(settings).toContain("httpBodies: [] as never[]");
    const client = read("apps/web/instrumentation-client.ts");
    expect(client).not.toMatch(/replayIntegration|replaysSessionSampleRate/);
    expect(client).toContain("dataCollection: DATA_COLLECTION");
  });
});

describe("the footer link", () => {
  it("is Privacy, pointing at an existing page", () => {
    const footer = renderToStaticMarkup(createElement(SiteFooter));
    expect(footer).toContain('href="/privacy"');
    expect(footer).toContain(">Privacy<");
    expect(existsSync(path.join(app, "privacy/page.tsx"))).toBe(true);
  });

  it("is on the home page", () => {
    expect(renderToStaticMarkup(createElement(Overview))).toContain('href="/privacy"');
  });

  // The demo pages need the request-time environment, so they are checked on the source.
  it.each(["sites/[site]/page.tsx", "sites/[site]/book/page.tsx"])("is on %s", (file) => {
    expect(readFileSync(path.join(app, file), "utf8")).toContain("<SiteFooter />");
  });
});
