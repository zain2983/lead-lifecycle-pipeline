import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Overview from "../app/page.tsx";

const root = path.resolve(import.meta.dirname, "../../..");
const app = path.resolve(import.meta.dirname, "../app");
const html = renderToStaticMarkup(createElement(Overview));
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1] as string);
const metric = (name: string) => html.match(new RegExp(`data-metric="${name}">([^<]+)<`))?.[1];

describe("the overview page", () => {
  it("renders every section and says what kind of work it is", () => {
    for (const heading of [
      "What it does",
      "Case studies",
      "Try the demo",
      "Evidence",
      "Honest limits",
    ]) {
      expect(html).toContain(`<h2>${heading}</h2>`);
    }
    expect(html).toContain("synthetic clicks, no ad spend, a simulated customer");
  });

  it("links to the case studies, the demo and the public status", () => {
    for (const route of [
      "/case-studies/agent",
      "/case-studies/conversions",
      "/sites/saas",
      "/sites/rehab",
      "/scenarios",
      "/status",
    ]) {
      expect(hrefs).toContain(route);
    }
    for (const route of ["case-studies/agent", "case-studies/conversions", "scenarios", "status"]) {
      expect(existsSync(path.join(app, route, "page.tsx")), route).toBe(true);
    }
    expect(hrefs.some((href) => href.startsWith("/console"))).toBe(false);
  });

  it("links only to files and folders that exist in the repo", () => {
    const linked = hrefs.flatMap((href) => href.match(/\/(?:blob|tree)\/main\/(.+)$/)?.[1] ?? []);
    expect(linked.length).toBeGreaterThan(5);
    for (const file of linked) expect(existsSync(path.join(root, file)), file).toBe(true);
  });

  it("shows the numbers of the files it cites", () => {
    const results = read("docs/evidence/phase-6/README.md");
    for (const version of ["v2", "v3"]) {
      const row = results.match(new RegExp(`\\| ${version} +\\|[^\\n]*?\\| test +\\| (\\d+/\\d+)`));
      expect(metric(version), version).toBe(row?.[1]);
    }
    const gap = read("docs/evidence/phase-13/01-seeded-month.md").match(/Unexplained gap: (\d+)/);
    expect(metric("gap")).toBe(gap?.[1]);
  });
});
