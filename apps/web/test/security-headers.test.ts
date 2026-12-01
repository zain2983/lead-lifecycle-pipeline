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

  it("allows eval in next dev only, and no frame around any page", () => {
    expect(of(true, false)["Content-Security-Policy"]).toContain("'unsafe-eval'");
    const built = of(false, true)["Content-Security-Policy"];
    expect(built).not.toContain("'unsafe-eval'");
    expect(built).toContain("frame-ancestors 'none'");
    expect(built).toContain("object-src 'none'");
  });
});
