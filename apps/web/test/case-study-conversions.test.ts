import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ConversionsCaseStudy from "../app/case-studies/conversions/page.tsx";

const root = path.resolve(import.meta.dirname, "../../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const html = renderToStaticMarkup(createElement(ConversionsCaseStudy));
const text = html.replace(/<[^>]+>/g, "");
// The formatter pads Markdown table cells: compare with the padding collapsed.
const twin = read("docs/case-studies/conversions/README.md").replace(/ {2,}/g, " ");

const month = read("docs/evidence/phase-13/01-seeded-month.md");
const trace = read("docs/evidence/phase-13/02-trace.md");
const daily = read("docs/evidence/phase-13/incident/daily.txt");
const incident = read("docs/qa/incident/README.md");

/** The cells of every Markdown table row under one `## heading`, without padding. */
function table(markdown: string, heading: string): string[][] {
  const section = markdown.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0];
  if (!section) throw new Error(`no section ${heading}`);
  return section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}

/** The page's rows that carry `attribute`: the row's attributes and the text of its cells. */
function rows(attribute: string): { attributes: string; cells: string[] }[] {
  return [...html.matchAll(new RegExp(`<tr (${attribute}=[^>]*)>(.*?)</tr>`, "g"))].map((row) => ({
    attributes: row[1] ?? "",
    cells: [...(row[2] ?? "").matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map((cell) =>
      (cell[1] ?? "").replace(/<[^>]+>/g, ""),
    ),
  }));
}
const attribute = (attributes: string, name: string) =>
  attributes.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? "";

describe("/case-studies/conversions", () => {
  it("renders every section and says what is simulated", () => {
    for (const heading of [
      "The problem (simulated)",
      "The path of one sale",
      "Decisions",
      "The reconciliation",
      "The incident drill",
      "Broken installs, caught by tests",
      "Honest limits",
    ]) {
      expect(html).toContain(`<h2>${heading}</h2>`);
      expect(twin).toContain(`\n## ${heading}\n`);
    }
    expect(text).toContain("The business is invented and all data is synthetic.");
    expect(text).toContain("synthetic clicks, no ad spend, no campaign.");
    expect(text).toContain("no Google Ads client account was opened");
  });

  it("shows the seeded month's hop table as the report has it", () => {
    const reported = table(month, "Hop by hop").slice(2);
    const shown = rows("data-hop");
    expect(shown).toHaveLength(reported.length);
    for (const row of shown) {
      const hop = attribute(row.attributes, "data-hop");
      const destination = attribute(row.attributes, "data-destination");
      const source = reported.find((cells) => cells[0] === hop && cells[1] === destination);
      expect(row.cells.slice(1), `${hop} ${destination}`).toEqual(source?.slice(3));
      expect(twin).toContain(`| ${row.cells.join(" | ")} |`);
    }
    expect(month).toContain("**Unexplained gap: 0**");
    expect(text).toContain("Unexplained gap: 0.");
  });

  it("shows the exclusion counts of the report", () => {
    const reported = table(month, "Excluded by policy").slice(2);
    const shown = rows("data-reason");
    expect(shown.length).toBeGreaterThan(0);
    for (const row of shown) {
      const reason = attribute(row.attributes, "data-reason");
      const destination = attribute(row.attributes, "data-destination");
      const source = reported.find((cells) => cells[1] === destination && cells[3] === reason);
      expect(row.cells[1], `${destination} ${reason}`).toBe(source?.[2]);
      expect(twin).toContain(`| ${destination} | \`${reason}\` | ${row.cells[1]} |`);
    }
  });

  it("counts the trace's records as the trace has them", () => {
    const failed = trace.match(/no check failed/g) ?? [];
    const broke = trace.match(/^\d+\. .*\*\*Click ID captured\*\*/gm) ?? [];
    expect([failed.length, broke.length]).toEqual([6, 4]);
    expect(trace).toContain("Sampled 10.");
    expect(text).toContain("In this run 6 failed no check. The other 4 first broke");
  });

  it("shows the incident's days and totals as the evidence has them", () => {
    const days = daily.trim().split("\n");
    const shown = rows("data-day");
    expect(shown).toHaveLength(days.length);
    for (const [index, line] of days.entries()) {
      const match = line.match(
        /^(\S+) (\w+)\s+unexplained=0 no_click_id google (\S+) meta (\S+) alerts=\[(.*)\]$/,
      );
      const [, date, state, google, meta, alerts] = match ?? [];
      const expected = [date, state, google, meta, alerts ? "both" : "none"];
      expect(shown[index]?.cells).toEqual(expected);
      expect(twin).toContain(`| ${expected.join(" | ")} |`);
    }
    // The write-up wraps lines inside quotes: compare it as running text.
    const prose = incident.replace(/\n>? */g, " ");
    for (const fact of [
      "on 11-26, 22 of 22 ad visits",
      "0 of 50 ad visits",
      "41 leads",
      "67 conversions per platform",
      "roughly 58 of the 67",
    ]) {
      expect(prose).toContain(fact);
    }
  });

  it("names the seven broken-install tests as the spec does", () => {
    const spec = read("apps/web/e2e/broken-installs.spec.ts");
    const names = [...spec.matchAll(/^test\(\s*"([^"]+)"/gm)].map((match) => match[1]);
    const shown = rows("data-install").map((row) => row.cells[0]?.replaceAll("&#x27;", "'"));
    expect(shown).toEqual(names);
    expect(shown).toHaveLength(7);
    for (const name of names) expect(twin).toContain(`| ${name} |`);
    expect(read("docs/evidence/phase-9/01-playwright.txt")).toContain("15 passed");
  });

  it("lists exactly the ledger's delivery states", () => {
    const states = read("packages/db/prisma/schema.prisma")
      .match(/enum DeliveryState \{([^@]+)@@map/)?.[1]
      ?.trim()
      .split(/\s+/);
    expect(rows("data-state").map((row) => row.cells[0])).toEqual(states);
  });

  it("links only to files that are in the repo, the same in the Markdown twin", () => {
    const linked = [...html.matchAll(/\/blob\/main\/([^"]+)"/g)].map((match) => match[1] ?? "");
    expect(linked.length).toBeGreaterThan(20);
    expect(linked.filter((file) => !existsSync(path.join(root, file)))).toEqual([]);

    const relative = [...twin.matchAll(/\]\(\.\.\/\.\.\/\.\.\/([^)]+)\)/g)].map(
      (match) => match[1] ?? "",
    );
    expect(relative.filter((file) => !existsSync(path.join(root, file)))).toEqual([]);
    expect(new Set(relative)).toEqual(new Set(linked));
  });
});
