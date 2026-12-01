import { describe, expect, it } from "vitest";
import { hashIdentifier, normalizeEmail, normalizePhone } from "../src/index.ts";

/**
 * Golden tests: every input, normalised value and hash below is copied from the platform's own page (read
 * 2026-11-29). The names and gmail.com addresses are the platforms' published examples, not people in this
 * project's data. A failure means our rules differ from the platform's, so don't edit the expected values.
 */

// https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/customer-information-parameters
describe("Meta's published examples", () => {
  it("email: trimmed and lower-cased", () => {
    expect(normalizeEmail("John_Smith@gmail.com", "meta")).toBe("john_smith@gmail.com");
    expect(hashIdentifier("email", "John_Smith@gmail.com", "meta")?.sha256).toBe(
      "62a14e44f765419d10fea99367361a727c12365e2520f32218d505ed9aa0f62f",
    );
  });

  it("phone: (650)555-1212 in the US becomes 16505551212", () => {
    const options = { defaultCallingCode: "1" };
    expect(normalizePhone("(650)555-1212", "meta", options)).toBe("16505551212");
    expect(hashIdentifier("phone", "(650)555-1212", "meta", options)?.sha256).toBe(
      "e323ec626319ca94ee8bff2e4c87cf613be6ea19919ed1364124e16807ab3176",
    );
  });
});

// https://developers.google.com/data-manager/api/devguides/concepts/formatting
describe("Google's formatting guide", () => {
  it("removes dots and the plus tag from gmail.com addresses", () => {
    expect(normalizeEmail("cloudy.sanfrancisco+shopping@gmail.com", "google")).toBe(
      "cloudysanfrancisco@gmail.com",
    );
  });

  it("keeps dots and plus signs on other domains", () => {
    expect(normalizeEmail("user.name+NYC@Example.com", "google")).toBe("user.name+nyc@example.com");
  });

  it("formats a US phone number as E.164 with the plus sign", () => {
    expect(normalizePhone("(800)555-0100", "google", { defaultCallingCode: "1" })).toBe(
      "+18005550100",
    );
  });
});

// The worked example table (the page prints upper-case hex; the guide says case doesn't matter for hex).
// https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events
describe("Google's worked example for offline conversions", () => {
  it("email", () => {
    expect(normalizeEmail("john.smith@EXAMPLE.COM", "google")).toBe("john.smith@example.com");
    expect(hashIdentifier("email", "john.smith@EXAMPLE.COM", "google")?.sha256).toBe(
      "8E621E3D0368631D263D07A351FA8D34FBA0D17C15FBCDEC11A5F58008D022A0".toLowerCase(),
    );
  });

  it("phone", () => {
    expect(normalizePhone("+1 (800) 555-0199", "google")).toBe("+18005550199");
    expect(hashIdentifier("phone", "+1 (800) 555-0199", "google")?.sha256).toBe(
      "78724165620B8A76386CAB242569EBC85DD2346F3F5AE88DC13BB57E31020B90".toLowerCase(),
    );
  });
});

// Enhanced conversions for web: the example value and its hash for each field.
// https://support.google.com/google-ads/answer/13258081
describe("Google Ads help's hashed examples", () => {
  it("email", () => {
    expect(hashIdentifier("email", "jdoe@example.com", "google")?.sha256).toBe(
      "a8af8341993604f29cd4e0e5a5a4b5d48c575436c38b28abbfd7d481f345d5db",
    );
  });

  it("phone", () => {
    expect(hashIdentifier("phone", "+11231234567", "google")?.sha256).toBe(
      "e9d3eef677f9a3b19820f92696be53d646ac4cea500e5f8fd08b00bc6ac773b1",
    );
  });
});

// https://business-api.tiktok.com/portal/docs/parameters/v1.3 (read 2026-12-01). Only the email example is
// used for a hash: the page's printed phone hash is one hex digit short.
describe("TikTok's published examples", () => {
  it("email: trimmed and lower-cased", () => {
    expect(normalizeEmail(" ALICE_abc@gmail.com ", "tiktok")).toBe("alice_abc@gmail.com");
    expect(hashIdentifier("email", " ALICE_abc@gmail.com ", "tiktok")?.sha256).toBe(
      "848a771458438fc2ec420560d769fb9b9b86851ee338ec56517baabd79d3bb4f",
    );
  });

  it("phone: E.164 with the plus sign", () => {
    expect(normalizePhone("+1 (213) 373-4253", "tiktok")).toBe("+12133734253");
  });
});
