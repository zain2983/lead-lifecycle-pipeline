import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gtmOption, loadGtm } from "../lib/gtm.ts";

const src = (file: string) => readFileSync(path.resolve(import.meta.dirname, "..", file), "utf8");

function fakePage() {
  const log: string[] = [];
  const scripts: { id: string; src: string }[] = [];
  const win: { dataLayer?: unknown[] } = {};
  const doc = {
    getElementById: (id: string) => scripts.find((s) => s.id === id) ?? null,
    createElement: () => ({ id: "", async: false, src: "" }),
    head: {
      appendChild: (node: unknown) => {
        scripts.push(node as { id: string; src: string });
        log.push("script");
      },
    },
  };
  return { win, doc, scripts, log };
}

describe("gtmOption", () => {
  it("passes the container to a non-sensitive site when it is set", () => {
    expect(gtmOption({ sensitive: false }, { gtmContainerId: "GTM-ABCD1234" })).toEqual({
      gtmContainerId: "GTM-ABCD1234",
    });
  });
  it("passes nothing when it is unset", () => {
    expect(gtmOption({ sensitive: false }, { gtmContainerId: null })).toEqual({});
  });
  it("passes nothing for a sensitive site, even when it is set", () => {
    expect(gtmOption({ sensitive: true }, { gtmContainerId: "GTM-ABCD1234" })).toEqual({});
  });
});

describe("loadGtm", () => {
  it("pushes gtm.js after what is already in the data layer, then adds the script once", () => {
    const { win, doc, scripts } = fakePage();
    win.dataLayer = [{ consentDefault: true }];
    loadGtm("GTM-ABCD1234", win, doc);
    loadGtm("GTM-ABCD1234", win, doc);
    expect(win.dataLayer[0]).toEqual({ consentDefault: true });
    expect(win.dataLayer[1]).toMatchObject({ event: "gtm.js" });
    expect(win.dataLayer).toHaveLength(2);
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.src).toBe("https://www.googletagmanager.com/gtm.js?id=GTM-ABCD1234");
  });
});

describe("the page wiring (checked on the source: the pages need the request-time environment)", () => {
  const provider = src("components/demo/capture-provider.tsx");
  it("loads the snippet after capture.start(), only when an ID was passed", () => {
    expect(provider.indexOf("instance.start()")).toBeGreaterThan(-1);
    expect(provider.indexOf("loadGtm(")).toBeGreaterThan(provider.indexOf("instance.start()"));
    expect(provider).toContain("if (gtmContainerId) loadGtm(");
  });
  it("has no noscript iframe", () => {
    for (const f of ["components/demo/capture-provider.tsx", "app/layout.tsx", "lib/gtm.ts"]) {
      expect(src(f)).not.toMatch(/<noscript|ns\.html/);
    }
  });
  it("is passed only by the two demo-site pages, and never by the scenarios, home, privacy or status", () => {
    for (const f of ["app/sites/[site]/page.tsx", "app/sites/[site]/book/page.tsx"]) {
      expect(src(f)).toContain("gtmOption(site, config)");
    }
    for (const f of [
      "app/scenarios/[scenario]/[mode]/page.tsx",
      "app/scenarios/[scenario]/[mode]/book/page.tsx",
      "app/page.tsx",
      "app/privacy/page.tsx",
      "app/status/page.tsx",
      "app/layout.tsx",
    ]) {
      expect(src(f)).not.toMatch(/gtm/i);
    }
  });
});
