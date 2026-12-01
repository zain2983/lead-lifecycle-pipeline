import { describe, expect, it } from "vitest";
import {
  cleanUrl,
  consentSignals,
  consentSnapshot,
  decorateUrl,
  gtagOn,
  isLinked,
  linkedSession,
  MAX_PARAM_LENGTH,
  mergeAttribution,
  newEventId,
  parseStored,
  readAttribution,
  readCookie,
  UUID_PATTERN,
} from "../src/index.ts";

const LANDING =
  "http://localhost:3100/sites/saas?gclid=Gc-AbC_123&gbraid=Gb1&wbraid=Wb1&fbclid=IwAR0AbCdEf&utm_source=newsletter&email=someone%40example.com";

describe("attribution", () => {
  it("reads every click ID and UTM with its case kept, and nothing else", () => {
    expect(readAttribution(LANDING)).toEqual({
      gclid: "Gc-AbC_123",
      gbraid: "Gb1",
      wbraid: "Wb1",
      fbclid: "IwAR0AbCdEf",
      utm_source: "newsletter",
      landing_url: cleanUrl(LANDING),
    });
    expect(cleanUrl(LANDING)).not.toContain("example.com");
    expect(readAttribution("http://localhost:3100/pricing?q=1")).toEqual({});
    expect(readAttribution(null)).toEqual({});
  });

  it("reads msclkid and ttclid with their case kept, and a new one replaces an older click", () => {
    const url = "https://a.example.com/?msclkid=AbC123dEf&ttclid=E.C.P.AbC-_x";
    expect(readAttribution(url)).toMatchObject({
      msclkid: "AbC123dEf",
      ttclid: "E.C.P.AbC-_x",
    });
    expect(cleanUrl(url)).toBe(url);
    expect(mergeAttribution(readAttribution(url), { gclid: "g" })).toEqual({
      gclid: "g",
      landing_url: cleanUrl(url),
    });
  });

  it("drops an over-long value instead of cutting it", () => {
    const long = "a".repeat(MAX_PARAM_LENGTH + 1);
    expect(readAttribution(`https://a.example.com/?gclid=${long}&fbclid=ok`).gclid).toBeUndefined();
    expect(cleanUrl(`https://a.example.com/?gclid=${long}`)).toBe("https://a.example.com/");
  });

  it("replaces all click IDs with a new click, and keeps them on a URL without one", () => {
    const first = readAttribution("https://a.example.com/?gclid=one&utm_source=a");
    const second = readAttribution("https://a.example.com/b?fbclid=two");
    expect(mergeAttribution(first, second)).toEqual({
      fbclid: "two",
      utm_source: "a",
      landing_url: "https://a.example.com/b?fbclid=two",
    });
    expect(mergeAttribution(first, {})).toEqual(first);
  });

  it("ignores a broken or foreign cookie", () => {
    expect(parseStored("not json")).toEqual({});
    expect(parseStored(JSON.stringify({ gclid: "x", other: "y", fbclid: 3 }))).toEqual({
      gclid: "x",
    });
    expect(readCookie("a=1; _fbc=fb.1.1700000000000.AbC; b=2", "_fbc")).toBe(
      "fb.1.1700000000000.AbC",
    );
  });
});

describe("consent", () => {
  it("is denied to the tags and unspecified on the record until someone answers", () => {
    expect(Object.values(consentSignals(null, false))).toEqual(Array(4).fill("denied"));
    expect(consentSnapshot(null, false)).toEqual({
      ad_storage: "unspecified",
      analytics_storage: "unspecified",
      ad_user_data: "unspecified",
      ad_personalization: "unspecified",
      gpc: false,
    });
  });

  it("never grants ad_personalization under GPC", () => {
    const all = { ads: true, analytics: true };
    expect(consentSignals(all, true)).toEqual({
      ad_storage: "granted",
      analytics_storage: "granted",
      ad_user_data: "granted",
      ad_personalization: "denied",
    });
    expect(consentSnapshot(null, true).ad_personalization).toBe("denied");
    expect(consentSignals(all, false).ad_personalization).toBe("granted");
  });

  it("pushes consent commands as the arguments object gtag uses", () => {
    const layer: unknown[] = [];
    gtagOn(layer)("consent", "default", { ad_storage: "denied" });
    expect(Object.prototype.toString.call(layer[0])).toBe("[object Arguments]");
    expect(Array.from(layer[0] as ArrayLike<unknown>)).toEqual([
      "consent",
      "default",
      { ad_storage: "denied" },
    ]);
  });
});

describe("linker", () => {
  const page = "http://localhost:3100/sites/saas";
  const hosts = ["127.0.0.1:3100"];

  it("decorates only links to a linked domain", () => {
    expect(isLinked("http://127.0.0.1:3100/sites/saas/book", hosts, page)).toBe(true);
    expect(isLinked("/sites/saas/book", hosts, page)).toBe(false);
    expect(isLinked("https://other.example.com/", hosts, page)).toBe(false);
    expect(isLinked("mailto:a@example.com", hosts, page)).toBe(false);
  });

  it("carries the click and the session, case kept", () => {
    const id = "0b6f4c1e-6a55-4f57-9d0e-0a1b2c3d4e5f";
    const url = decorateUrl(
      "http://127.0.0.1:3100/book?utm_source=link",
      page,
      { gclid: "Gc-AbC", utm_source: "ad", landing_url: page },
      id,
    );
    expect(new URL(url).searchParams.get("gclid")).toBe("Gc-AbC");
    expect(new URL(url).searchParams.get("utm_source")).toBe("link");
    expect(url).not.toContain("landing_url");
    expect(linkedSession(url)).toBe(id);
    expect(linkedSession(`${page}?llp_sid=nonsense`)).toBeNull();
  });
});

describe("event IDs", () => {
  it("are lower-case UUIDs, with and without randomUUID", () => {
    expect(newEventId()).toMatch(UUID_PATTERN);
    const insecure = {
      getRandomValues: (a: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(a),
    } as unknown as Crypto;
    expect(newEventId(insecure)).toMatch(UUID_PATTERN);
  });
});
