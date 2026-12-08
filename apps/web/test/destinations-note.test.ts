import { readFileSync } from "node:fs";
import path from "node:path";
import { AD_DESTINATIONS } from "@repo/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ConversionsCaseStudy from "../app/case-studies/conversions/page.tsx";
import Overview from "../app/page.tsx";
import { DestinationsNote } from "../lib/destinations-note.tsx";
import { StatusView } from "../lib/status/view.tsx";

const root = path.resolve(import.meta.dirname, "../../..");
/** Running text: no tags, no Markdown emphasis or quote marks, one space between words. */
const prose = (text: string) =>
  text
    .replace(/<[^>]+>/g, "")
    .replace(/\*\*|^> ?/gm, "")
    .replace(/\s+/g, " ")
    .trim();
const page = (element: Parameters<typeof renderToStaticMarkup>[0]) =>
  prose(renderToStaticMarkup(element));
const file = (name: string) => prose(readFileSync(path.join(root, name), "utf8"));

const NOTE = page(createElement(DestinationsNote));

describe("what the public pages say about the destinations", () => {
  it("counts the destinations the code has", () => {
    expect(AD_DESTINATIONS).toHaveLength(4);
    expect(NOTE).toContain("Four destinations are built.");
    expect(NOTE).toContain("Microsoft and TikTok are offline only: golden payloads, no account.");
    expect(NOTE).toContain("Meta has accepted test events");
    expect(NOTE).toContain("Google’s checks have run only against in-process fakes.");
    expect(NOTE).toContain("Nothing has reached Google, Microsoft or TikTok.");
    expect(NOTE).not.toContain("Nothing has been sent to any of the four.");
  });

  it.each([
    ["the overview", () => page(createElement(Overview))],
    ["the conversions case study", () => page(createElement(ConversionsCaseStudy))],
    ["the status page", () => page(createElement(StatusView, { status: null }))],
  ])("says it on %s", (_name, text) => {
    expect(text()).toContain(NOTE);
  });

  it("does not say on the overview that nothing was sent", () => {
    expect(page(createElement(Overview))).not.toContain("No conversion has been sent");
  });

  it.each(["README.md", "docs/case-studies/conversions/README.md"])("says it in %s", (name) => {
    const text = file(name);
    for (const claim of [
      "Four destinations are built.",
      "every Meta request carries a test event code).",
      "Meta has accepted test events",
      "offline only: golden payloads, no account",
      "Nothing has reached Google, Microsoft or TikTok.",
    ]) {
      expect(text).toContain(claim);
    }
  });
});
