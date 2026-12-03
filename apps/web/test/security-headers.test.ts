import { describe, expect, it } from "vitest";
import { securityHeaders } from "../lib/security-headers.ts";

const of = (development: boolean, production: boolean) =>
  Object.fromEntries(
    securityHeaders({ development, production }).map((h) => [h.key, h.value] as const),
  );

describe("securityHeaders", () => {
  it("sends HSTS on the production deployment only", () => {
    expect(of(false, true)["Strict-Transport-Security"]).toBe("max-age=31536000");
    expect(of(false, false)).not.toHaveProperty("Strict-Transport-Security");
  });

  it("denies the browser features no page uses, in every environment", () => {
    for (const [development, production] of [
      [true, false],
      [false, false],
      [false, true],
    ] as const) {
      const policy = of(development, production)["Permissions-Policy"] ?? "";
      for (const feature of ["camera", "microphone", "geolocation", "payment", "usb"]) {
        expect(policy).toContain(`${feature}=()`);
      }
      // Nothing is delegated to another origin, and nothing is switched on.
      expect(policy).not.toMatch(/=\((self|\*|")/);
    }
  });

  it("allows eval in next dev only, and no frame around any page", () => {
    expect(of(true, false)["Content-Security-Policy"]).toContain("'unsafe-eval'");
    const built = of(false, true)["Content-Security-Policy"];
    expect(built).not.toContain("'unsafe-eval'");
    expect(built).toContain("frame-ancestors 'none'");
    expect(built).toContain("object-src 'none'");
  });

  it("allows the Sentry ingest origin to be sent to only when one is given", () => {
    const connect = (extraConnect?: string[]) =>
      (
        securityHeaders({ development: false, production: true, extraConnect }).find(
          (h) => h.key === "Content-Security-Policy",
        )?.value ?? ""
      )
        .split("; ")
        .find((d) => d.startsWith("connect-src"));
    expect(connect()).toBe("connect-src 'self' https://challenges.cloudflare.com");
    expect(connect(["https://o0.ingest.example.com"])).toBe(
      "connect-src 'self' https://challenges.cloudflare.com https://o0.ingest.example.com",
    );
  });

  it("names the Tag Manager, GA4 and Meta pixel hosts only when GTM is on", () => {
    const csp = (gtm?: boolean) =>
      securityHeaders({ development: false, production: true, gtm }).find(
        (h) => h.key === "Content-Security-Policy",
      )?.value ?? "";
    for (const host of [
      "googletagmanager.com",
      "google-analytics.com",
      "facebook.com",
      "facebook.net",
    ]) {
      expect(csp()).not.toContain(host);
      expect(csp(false)).not.toContain(host);
    }
    const on = Object.fromEntries(
      csp(true)
        .split("; ")
        .map((d) => [d.split(" ")[0], d]),
    );
    expect(on["script-src"]).toContain("https://www.googletagmanager.com");
    expect(on["script-src"]).toContain("https://connect.facebook.net");
    for (const d of ["img-src", "connect-src"]) {
      expect(on[d]).toContain("https://*.google-analytics.com");
      expect(on[d]).toContain("https://*.analytics.google.com");
      expect(on[d]).toContain("https://www.facebook.com");
    }
    expect(on["frame-src"]).toBe("frame-src https://challenges.cloudflare.com");
  });
});
