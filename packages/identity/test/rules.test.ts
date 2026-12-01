import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  hashIdentifier,
  type IdentifierType,
  identifiersFor,
  normalizeEmail,
  normalizeIdentifier,
  normalizePhone,
} from "../src/index.ts";

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

describe("where the destinations differ", () => {
  it("Gmail dots and tags go for Google and stay for Meta", () => {
    const raw = "  Syn.Thetic+ads@GoogleMail.com ";
    expect(normalizeEmail(raw, "google")).toBe("synthetic@googlemail.com");
    expect(normalizeEmail(raw, "meta")).toBe("syn.thetic+ads@googlemail.com");
  });

  it("a space inside an address is removed for Google and refused for Meta", () => {
    expect(normalizeEmail("syn thetic@example.com", "google")).toBe("synthetic@example.com");
    expect(normalizeEmail("syn thetic@example.com", "meta")).toBeNull();
  });

  it("one synthetic phone: + for Google, digits for Meta", () => {
    expect(normalizePhone("+1 201-555-0142", "google")).toBe("+12015550142");
    expect(normalizePhone("+1 201-555-0142", "meta")).toBe("12015550142");
  });
});

describe("normalizeEmail refuses", () => {
  it.each(["", "   ", "plain", "a@", "@example.com", "a@b", "a@@example.com", "a@example..com"])(
    "%j",
    (raw) => {
      expect(normalizeEmail(raw, "google")).toBeNull();
      expect(normalizeEmail(raw, "meta")).toBeNull();
    },
  );

  it("a Gmail address with nothing left before the @", () => {
    expect(normalizeEmail("+tag@gmail.com", "google")).toBeNull();
  });
});

describe("normalizePhone", () => {
  const us = { defaultCallingCode: "1" };

  it("takes international forms without a default code", () => {
    expect(normalizePhone("0044 20 7946 0958", "meta")).toBe("442079460958");
    expect(normalizePhone("+44 (0)20 7946 0958", "google")).toBe("+442079460958");
  });

  it("completes a national number only with a calling code", () => {
    expect(normalizePhone("201-555-0142", "meta")).toBeNull();
    expect(normalizePhone("201-555-0142", "meta", us)).toBe("12015550142");
    expect(normalizePhone("1 (201) 555-0142", "meta", us)).toBe("12015550142");
    expect(normalizePhone("020 7946 0958", "meta", { defaultCallingCode: "44" })).toBe(
      "442079460958",
    );
    // Might already carry the country code: refused rather than doubled.
    expect(normalizePhone("44 20 7946 0958", "meta", { defaultCallingCode: "44" })).toBeNull();
  });

  it.each([
    "",
    "555-0142",
    "+1 201-555-014",
    "+1 201-555-01420",
    "+1 201-555-0142 ext 7",
    "1-800-SYNTH",
    "+0 000 000 000",
    "+1234567890123456",
    "201+555+0142",
  ])("refuses %j", (raw) => {
    expect(normalizePhone(raw, "google", us)).toBeNull();
    expect(normalizePhone(raw, "meta", us)).toBeNull();
  });

  it("rejects a calling code that isn't one", () => {
    expect(() => normalizePhone("201-555-0142", "meta", { defaultCallingCode: "+1" })).toThrow();
  });
});

describe("hash once", () => {
  it("never hashes a hash again", () => {
    const first = hashIdentifier("email", "synthetic@example.com", "google");
    expect(first?.sha256).toBe(sha("synthetic@example.com"));
    for (const type of ["email", "phone"] as const) {
      expect(hashIdentifier(type, first?.sha256 ?? "", "google", { defaultCallingCode: "1" })).toBe(
        null,
      );
    }
    // A hash made only of digits would still be far longer than a phone number.
    expect(hashIdentifier("phone", "1".repeat(64), "meta", { defaultCallingCode: "1" })).toBeNull();
  });

  it("takes email and phone only: never an IP address, user agent, fbc or fbp", () => {
    for (const type of ["client_ip_address", "client_user_agent", "fbc", "fbp"]) {
      expect(() => normalizeIdentifier(type as IdentifierType, "x", "meta"), type).toThrow(
        TypeError,
      );
      expect(() => hashIdentifier(type as IdentifierType, "x", "meta"), type).toThrow(TypeError);
    }
    const extra = { fbp: "fb.1.1596403881668.1116446470", client_ip_address: "192.0.2.1" };
    expect(identifiersFor(extra as Record<string, string>)).toEqual([]);
  });

  it("makes one row per destination rule set, leaving out what can't be normalised", () => {
    const rows = identifiersFor({ email: "Syn.Thetic@gmail.com", phone: "+1 201-555-0142" });
    expect(rows).toEqual([
      { type: "email", normalizedFor: "google", sha256: sha("synthetic@gmail.com") },
      { type: "phone", normalizedFor: "google", sha256: sha("+12015550142") },
      { type: "email", normalizedFor: "meta", sha256: sha("syn.thetic@gmail.com") },
      { type: "phone", normalizedFor: "meta", sha256: sha("12015550142") },
      { type: "email", normalizedFor: "tiktok", sha256: sha("syn.thetic@gmail.com") },
      { type: "phone", normalizedFor: "tiktok", sha256: sha("+12015550142") },
    ]);
    expect(identifiersFor({ email: null, phone: "call me" })).toEqual([]);
  });
});
