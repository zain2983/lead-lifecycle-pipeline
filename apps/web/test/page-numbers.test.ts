import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AgentCaseStudy from "../app/case-studies/agent/page.tsx";
import ConversionsCaseStudy from "../app/case-studies/conversions/page.tsx";
import Overview from "../app/page.tsx";

/**
 * A catch-all against drift. The pages quote results (`29/30`, `98.9%`, `45 of 90`); the files they cite are
 * the source. Every ratio and percentage on `/` and both case studies must appear, written the same way,
 * somewhere in the evidence, report or write-up files of the repo. The other tests in this folder tie
 * specific numbers to specific files; this one catches a number nobody tied to anything.
 */
const root = path.resolve(import.meta.dirname, "../../..");

function files(dir: string): string[] {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(rel);
    return /\.(md|txt|json)$/.test(entry.name) ? [rel] : [];
  });
}

const corpus = ["docs", "evals"]
  .flatMap(files)
  .filter((file) => statSync(path.join(root, file)).size < 5_000_000)
  .map((file) => readFileSync(path.join(root, file), "utf8"))
  .join("\n");

const text = (page: () => unknown) =>
  renderToStaticMarkup(createElement(page as () => never))
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, " ");

/** `29/30`, `45 of 90`, `98.9%`, `100%`. */
const QUOTED = /\b\d+(?:\.\d+)?%|\b\d+\/\d+\b|\b\d+ of \d+\b/g;

/** In a report a ratio can be written `45 of 90` where the page says `45/90`, and a percent with one decimal. */
function inCorpus(token: string): boolean {
  if (corpus.includes(token)) return true;
  const ratio = token.match(/^(\d+) of (\d+)$/);
  if (ratio) return corpus.includes(`${ratio[1]}/${ratio[2]}`);
  const percent = token.match(/^(\d+)%$/);
  if (percent) return corpus.includes(`${percent[1]}.0%`);
  return false;
}

describe.each([
  ["/", Overview],
  ["/case-studies/agent", AgentCaseStudy],
  ["/case-studies/conversions", ConversionsCaseStudy],
])("numbers on %s", (route, page) => {
  const tokens = [...new Set(text(page).match(QUOTED) ?? [])];

  it("quotes some results", () => {
    expect(tokens.length).toBeGreaterThan(0);
  });

  it("has every quoted ratio and percentage in a file of the repo", () => {
    expect(
      tokens.filter((token) => !inCorpus(token)),
      `${route}: numbers that no evidence, report or write-up file contains`,
    ).toEqual([]);
  });
});
