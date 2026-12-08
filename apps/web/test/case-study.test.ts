import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AgentCaseStudy from "../app/case-studies/agent/page.tsx";

const root = path.resolve(import.meta.dirname, "../../..");
const html = renderToStaticMarkup(createElement(AgentCaseStudy));

/** "100.0% (153/153)" in a report is "100% (153/153)" on the page. */
function heldOut(version: number, metric: string): string {
  const report = readFileSync(
    path.join(root, `evals/reports/2026-11-30-v${version}.md`),
    "utf8",
  ).split("## test split")[1];
  const value = report?.match(new RegExp(`\\| ${metric} \\| ([^|]+?) \\|`))?.[1];
  if (!value) throw new Error(`v${version} report has no held-out ${metric}`);
  return value.replace("100.0%", "100%");
}

describe("/case-studies/agent", () => {
  it("renders every section and says the customer is invented", () => {
    for (const heading of [
      "The problem (simulated)",
      "The workflow",
      "Safety by design",
      "Version 1, 2 and 3",
      "Version 5: a fix the gate blocked",
      "Version 6: three runs a side",
      "Version 7: a check on what leaves",
      "The model swap",
      "Read this before quoting version 2",
      "The same pattern, second domain",
      "What I’d build next",
    ]) {
      expect(html).toContain(`<h2>${heading}</h2>`);
    }
    expect(html).toContain("The customer is invented and all data is synthetic.");
  });

  it("states the ticket runs as the report does", () => {
    const report = readFileSync(path.join(root, "evals/tickets/reports/2026-12-01-v1.md"), "utf8");
    expect(report).toContain("| case_pass_rate | 96.7% (29/30) |");
    expect(report).toContain("| v1 | mean | 100.0% (45/45) | 96.8% (212/219) |");
    expect(html).toContain('<span data-tickets="dev">29/30</span>');
    expect(html).toContain('<span data-tickets="test">45/45</span>');
  });

  it("states ticket version 2 as promoted then, with the numbers of its series", () => {
    const file = (name: string) => readFileSync(path.join(root, name), "utf8");
    expect(file("evals/tickets/reports/2026-12-01-v2.md")).toContain(
      "| case_pass_rate | 91.2% (31/34) |",
    );
    const evidence = (name: string) => file(`docs/evidence/ticket-v2/${name}`);
    expect(evidence("02-gate.txt")).toContain("gate: v2 against v1: PASS");
    expect(evidence("04-series-v2.txt")).toContain("| cases passed on the majority | 15/15 |");
    expect(evidence("04-series-v2.txt")).toContain(
      "| v2 | mean | 97.8% (44/45) | 96.3% (211/219) |",
    );
    expect(evidence("05-series-v1.txt")).toContain("| cases passed on the majority | 14/15 |");
    expect(evidence("05-series-v1.txt")).toContain(
      "| v1 | mean | 95.6% (43/45) | 97.3% (213/219) |",
    );
    expect(evidence("01-versions.txt")).toMatch(/'version': 2, .*'isActive': True/);
    expect(html).toContain('<span data-tickets-v2="dev">31/34</span>');
    for (const [name, value] of [
      ["majority", "15/15"],
      ["majority-v1", "14/15"],
      ["fields", "96.3%"],
      ["fields-v1", "97.3%"],
    ]) {
      expect(html).toContain(`<span data-tickets-v2="${name}">${value}</span>`);
    }
    const text = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(text).toContain("version 2 passed the gate and became the running version.");
  });

  it("states ticket version 4 as the running version, with the numbers of its series", () => {
    const file = (name: string) => readFileSync(path.join(root, name), "utf8");
    expect(file("docs/evidence/ticket-v4/07-gate.txt")).toContain("gate: v4 against v2: PASS");
    expect(file("docs/evidence/ticket-v4/08-versions-after.txt")).toContain(
      '{"version":4,"isActive":true}',
    );
    const v4 = file("evals/tickets/reports/2026-12-08-v4.md");
    const v2 = file("evals/tickets/reports/2026-12-08-v2.md");
    expect(v4).toContain("| v4 | mean | 95.0% (57/60) | 88.4% (260/294) |");
    expect(v4).toContain("| v4 | mean | 97.8% (44/45) | 95.9% (210/219) |");
    expect(v2).toContain("| v2 | mean | 96.7% (58/60) | 89.8% (264/294) |");
    expect(v2).toContain("| v2 | mean | 97.8% (44/45) | 96.3% (211/219) |");
    for (const [name, value] of [
      ["majority", "19/20"],
      ["fields", "88.4%"],
      ["fields-v2", "89.8%"],
      ["held-fields", "95.9%"],
      ["held-fields-v2", "96.3%"],
    ]) {
      expect(html).toContain(`<span data-tickets-v4="${name}">${value}</span>`);
    }
    const text = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(text).toContain("Version 4 passed the gate and is the running version.");
  });

  it("states ticket version 3 as blocked and not promoted, and the test-2 leak, with the numbers of the evidence", () => {
    const file = (name: string) =>
      readFileSync(path.join(root, "docs/evidence/ticket-v3", name), "utf8");
    expect(file("03-gate.txt")).toContain("gate: v3 against v2: PASS");
    expect(file("06-series-v3.txt")).toContain("| cases passed on the majority | 15/15 |");
    expect(file("06-series-v3.txt")).toContain("| v3 | mean | 97.8% (44/45) | 96.8% (212/219) |");
    expect(file("07-series-v2.txt")).toContain("| cases passed on the majority | 14/15 |");
    expect(file("07-series-v2.txt")).toContain("| v2 | mean | 95.6% (43/45) | 94.5% (207/219) |");
    expect(file("09-versions-after-revert.txt")).toMatch(/'version': 2, .*'isActive': True/);
    expect(file("05-gate-after-test-2.txt")).toContain("gate: v3 against v2: BLOCKED");
    const text3 = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(text3).toContain("It was not promoted: version 2 stayed the running version.");
    expect(file("08-test-2-v3.txt")).toContain(
      "| v3 | 2 | 95.0% (19/20) | 88.8% (87/98) | 95.0% (19/20) | 1 |",
    );
    for (const [name, value] of [
      ["majority", "15/15"],
      ["majority-v2", "14/15"],
      ["fields", "96.8%"],
      ["fields-v2", "94.5%"],
    ]) {
      expect(html).toContain(`<span data-tickets-v3="${name}">${value}</span>`);
    }
  });

  it("says who decided the live runs and what they did not cover", () => {
    const text = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(text).toContain(
      "A script posted those decisions to the console’s endpoint; no person clicked.",
    );
    expect(text).toContain(
      "Live, versions 2, 6 and 7 each have one approved write and one rejection",
    );
    expect(text).toContain("removed nothing in version 7’s two runs");
    expect(text).toContain("the quote check removed nothing in version 6’s.");
    expect(text).not.toContain("no live approval run");
    expect(text).toContain("HubSpot did not deliver the trigger");
    expect(text).not.toContain("approval used version 1");
    for (const run of ["sim-v2-live", "sim-v6-live"]) {
      const evidence = (file: string) =>
        readFileSync(path.join(root, "docs/evidence", run, file), "utf8");
      expect(evidence("02-approve.txt")).toContain("approve -> 200");
      expect(evidence("03-reject.txt")).toContain('"outcome":"rejected"');
      expect(evidence("06-database.txt").match(/no person clicked/g)).toHaveLength(2);
    }
    const trace = readFileSync(
      path.join(root, "docs/evidence/sim-v6-live/05-sim-trace.txt"),
      "utf8",
    );
    expect(trace.match(/"quoteCheck": \{"failed": \[\], "downgradedFrom": null\}/g)).toHaveLength(
      2,
    );
  });

  it("shows the held-out numbers of the generated reports", () => {
    const rows = [...html.matchAll(/<tr data-metric="(\w+)">(.*?)<\/tr>/g)];
    expect(rows).toHaveLength(6);
    for (const [, metric = "", row = ""] of rows) {
      const cells = [...row.matchAll(/<td>(.*?)<\/td>/g)].map((cell) => cell[1] ?? "");
      expect(cells).toHaveLength(3);
      cells.forEach((cell, index) => {
        const reported = heldOut(index + 1, metric);
        // A cell is the report's whole value, or only its fraction: "27/30" of "90.0% (27/30)".
        expect([reported, reported.match(/\((.+)\)/)?.[1]], `v${index + 1} ${metric}`).toContain(
          cell,
        );
      });
    }
  });

  it("shows version 5 as blocked, with the numbers of its report and repeats", () => {
    const report = readFileSync(path.join(root, "evals/reports/2026-12-01-v5.md"), "utf8");
    const shown = html.match(/<span data-v5="test">([^<]+)<\/span>/)?.[1];
    expect(report.split("## test split")[1]).toContain(`| case_pass_rate | 93.3% (${shown}) |`);
    const file = (name: string) => readFileSync(path.join(root, "docs/evidence/v5", name), "utf8");
    expect(file("gate-v5.txt")).toContain("gate: v5 against v2: BLOCKED");
    const { repeats } = JSON.parse(file("repeat-flipped.json")) as {
      repeats: { disposition: string }[];
    };
    expect(repeats.filter((r) => r.disposition === "spam")).toHaveLength(1);
  });

  it("shows version 6 as promoted, with the numbers of the comparison", () => {
    const report = readFileSync(path.join(root, "evals/reports/compare-v2-v6.md"), "utf8");
    const shown = (side: string) => html.match(new RegExp(`<span data-v6="${side}">([^<]+)<`))?.[1];
    expect(report).toContain(
      `| cases passed on the majority | ${shown("baseline")} | ${shown("candidate")} |`,
    );
    expect(report).toContain("| mean field accuracy | 97.8% (449/459) | 98.9% (454/459) |");
    const gate = readFileSync(path.join(root, "docs/evidence/v6/gate-v6.txt"), "utf8");
    expect(gate).toContain("gate: v6 against v2: PASS");
    const text = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(text).toContain("Version 6 was the running version until version 7.");
    expect(text).not.toContain("still the running version");
  });

  it("shows version 7 as the running version, with the numbers of the comparison", () => {
    const file = (name: string) => readFileSync(path.join(root, name), "utf8");
    const shown = (side: string) => html.match(new RegExp(`<span data-v7="${side}">([^<]+)<`))?.[1];
    expect(file("evals/reports/compare-v7-v6.md").length).toBeGreaterThan(0);
    const readme = file("docs/evidence/lead-v7/README.md");
    expect(readme).toContain(`**${shown("baseline")}**`);
    expect(readme).toContain(`**${shown("candidate")}**`);
    expect(readme).toContain("98.3% (451/459)");
    expect(readme).toContain("none of the 146 version 7 answers");
    expect(file("docs/evidence/lead-v7/gate-v7.txt")).toContain("gate: v7 against v6: PASS");
    const text = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(text).toContain("Version 7 is the running version.");
    expect(text).toContain("This is version 7,");
  });

  it("links only to files that are in the repo", () => {
    const linked = [...html.matchAll(/\/blob\/main\/([^"]+)"/g)].map((match) => match[1] ?? "");
    expect(linked.length).toBeGreaterThan(10);
    expect(linked.filter((file) => !existsSync(path.join(root, file)))).toEqual([]);
  });
});
