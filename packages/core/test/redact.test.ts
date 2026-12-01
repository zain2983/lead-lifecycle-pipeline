import { describe, expect, it } from "vitest";
import { errorText, logLine, redact, redactText } from "../src/redact.ts";

// Built from pieces so the secret scan doesn't read these as real credentials.
const hubspotKey = ["pat", "na1", "0f9d1c2e-aaaa-bbbb-cccc-000000000000"].join("-");
const googleKey = `AIza${"a1B2".repeat(9)}`;

describe("redactText", () => {
  it.each([
    ["Contact already exists: sana.k+demo@example.com", "sana.k"],
    ["GET /contacts/sana%40example.com?idProperty=email -> 404", "sana%40"],
    ["phone +1 201-555-0143 is invalid", "555-0143"],
    ["phone (201) 555-0143 is invalid", "555-0143"],
    ["to=%2B12015550143", "12015550143"],
    ["connect ECONNREFUSED 203.0.113.77:5432", "203.0.113.77"],
    ["from 2001:db8:85a3::8a2e:370:7334.", "8a2e"],
    ["landed on /sites/saas?gclid=Secret-Click_1&x=2", "Secret-Click"],
    ["fbc fb.1.1700000000000.IwSecretClick", "IwSecretClick"],
    ["/callback?code=na1-secret-code&state=x", "secret-code"],
    [`Authorization: Bearer ${hubspotKey}`, "0f9d1c2e"],
    [`key ${googleKey}`, googleKey],
    ["postgresql://app.user:hunter2secret@db.example.com:5432/app", "hunter2secret"],
    ['{"status":"error","firstname":"Zyxwolda","x":1}', "Zyxwolda"],
    ["Invalid value: { lastName: 'Quarrington' }", "Quarrington"],
  ])("removes it from %j", (text, secret) => {
    expect(redactText(text)).not.toContain(secret);
  });

  // Text a caller sends can end up in an error message: matching it must not take quadratic time.
  it.each(["a", "a.", "a@", "a-", "eyJ-", "%40", "+1 "])(
    "stays fast on a long run of %j",
    (unit) => {
      const started = performance.now();
      redactText(unit.repeat(100_000 / unit.length));
      expect(performance.now() - started).toBeLessThan(1_000);
    },
  );

  it("leaves IDs, times, versions, codes and reasons alone", () => {
    const text =
      "run 6f1d2c3b-5550-4143-9a1b-0123456789ab contact 5530001 at 2026-12-01T10:00:00.000Z (12:00:00+0000) " +
      "HTTP 400, code=100 ECONNRESET @repo/core pkg@2.6.9 'x'::jsonb v1:abcdef web:prisma";
    expect(redactText(text)).toBe(text);
  });
});

describe("redact and logLine", () => {
  it("blanks sensitive keys at any depth, and keeps the rest", () => {
    expect(
      redact({
        leadId: "abc",
        portalId: 900000001n,
        deep: [{ first_name: "Zyxwolda", gclid: "x1", ip: null, state: "accepted" }],
      }),
    ).toEqual({
      leadId: "abc",
      portalId: "900000001",
      deep: [{ first_name: "[redacted]", gclid: "[redacted]", ip: null, state: "accepted" }],
    });
    expect(logLine({ error: new Error("no contact for a@example.com") })).toBe(
      '{"error":"no contact for [email]"}',
    );
  });
});

describe("the Microsoft and TikTok click IDs", () => {
  it("are removed by key and by their query parameter", () => {
    expect(redact({ msclkid: "AbC1", ttclid: "E.C.P.x", MicrosoftClickId: "AbC1" })).toEqual({
      msclkid: "[redacted]",
      ttclid: "[redacted]",
      MicrosoftClickId: "[redacted]",
    });
    expect(errorText(new Error("GET /lp?msclkid=AbC1&ttclid=E.C.P.x"))).toBe(
      "GET /lp?msclkid=[redacted]&ttclid=[redacted]",
    );
  });
});

describe("errorText", () => {
  it("keeps only a Prisma error's reason, not the query it quotes", () => {
    const error = new Error(
      'Invalid `prisma.lead.create()` invocation:\n{ data: { firstName: "Zyxwolda" } }\n\nArgument `source` is missing.',
    );
    error.name = "PrismaClientValidationError";
    expect(errorText(error)).toBe("Argument `source` is missing.");
  });

  it("redacts before cutting to length", () => {
    expect(errorText(new Error(`${"x".repeat(20)} someone@example.com`), 28)).not.toContain("some");
  });
});
