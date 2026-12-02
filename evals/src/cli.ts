import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ticketSuite } from "../tickets/suite.ts";
import { gateText, loadGate, runGate } from "./gate.ts";
import { leadSuite } from "./leads.ts";
import type { Recording } from "./record.ts";
import { findRuns, readRecordings as readFrom, readVoids, withoutVoid } from "./recordings.ts";
import { replay } from "./replay.ts";
import { compareReport, reportSplits } from "./report.ts";
import { agentSource, sourceHash } from "./source.ts";
import { SPLITS, type Split, type Suite } from "./suite.ts";

const SUITES: Record<string, Suite> = { leads: leadSuite, tickets: ticketSuite };

const USAGE = `pnpm eval <command> [--suite leads|tickets]   leads unless said; replay does both
  run --version N --split dev|test|test-2 [--resume <evalRunId>] [--source <dir>] [--concurrency 1-4]
      [--interval-ms 5000] [--limit N]      live runs on the local Sim (costs model calls)
      [--logs <dir>] [--max-calls N]
  run --version N --split test|test-2 --against M [--against-source <dir>] [--source <dir>] [--runs 3]
      [--resume <seriesId>] [--logs <dir>] [--max-calls N] [--interval-ms 5000]
                                            a held-out series: every case --runs times on N and on M,
                                            interleaved, one at a time
  run --version N --split test --runs 3     a first version, with no baseline: the series is its own
  compare N M                               per-metric and per-category difference, from recordings
  report N                                  rewrite evals/reports/<date>-vN.md from recordings
  gate N [--baseline M]                     apply evals/gate.yaml to recordings; exit 1 if blocked
  replay                                    CI: re-score every recording and gate the current source
  promote <approvalId>                      a rejected approval becomes a candidate case to label`;

function version(text: string | undefined): number {
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1) throw new Error(`not a deployment version: ${text}\n${USAGE}`);
  return n;
}

/** Recordings of every series that isn't void: a void series is never scored (ADR 0009). */
const readRecordings = (suite: Suite) =>
  withoutVoid(readFrom(path.join(suite.root, "recordings")), readVoids(suite.root));
const gateOf = (suite: Suite) => loadGate(path.join(suite.root, "gate.yaml"));

function compare(base: number, target: number, suite: Suite): number {
  const all = readRecordings(suite);
  const pairs = reportSplits.flatMap((split): [Recording[], Recording[]][] => {
    const b = findRuns(all, target, split).map((r) => r.recording);
    // The baseline's runs of the target's series, when it was run in it.
    const a = findRuns(all, base, split, b[0]?.meta.series?.id).map((r) => r.recording);
    return a.length && b.length ? [[a, b]] : [];
  });
  if (!pairs.length) {
    console.error(`no split is recorded for both v${base} and v${target}`);
    return 1;
  }
  const text = compareReport(pairs, suite);
  const file = path.join(suite.root, "reports", `compare-v${base}-v${target}.md`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  console.info(text);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv.filter((a) => a !== "--"),
    allowPositionals: true,
    options: {
      version: { type: "string" },
      split: { type: "string" },
      resume: { type: "string" },
      source: { type: "string" },
      concurrency: { type: "string" },
      "interval-ms": { type: "string" },
      limit: { type: "string" },
      baseline: { type: "string" },
      against: { type: "string" },
      "against-source": { type: "string" },
      runs: { type: "string" },
      logs: { type: "string" },
      "max-calls": { type: "string" },
      suite: { type: "string" },
    },
  });
  const [command, a, b] = positionals;
  const suite = SUITES[values.suite ?? "leads"];
  if (!suite) throw new Error(`--suite must be leads or tickets\n${USAGE}`);
  if (command === "run") {
    const split = values.split as Split;
    if (!SPLITS.includes(split)) throw new Error(`--split must be dev, test or test-2\n${USAGE}`);
    const budget = values["max-calls"] === undefined ? undefined : Number(values["max-calls"]);
    if (budget !== undefined && !(Number.isInteger(budget) && budget > 0)) {
      throw new Error(`--max-calls must be a positive number\n${USAGE}`);
    }
    const shared = {
      suite,
      ...(values.source && { source: values.source }),
      ...(values.resume && { resume: values.resume }),
      ...(values.logs && { logs: values.logs }),
      ...(values["interval-ms"] && { intervalMs: Number(values["interval-ms"]) }),
      ...(budget !== undefined && { maxCalls: budget }),
    };
    if (values.against || values.runs) {
      if (split === "dev")
        throw new Error(`a series is a held-out run: --split test or test-2\n${USAGE}`);
      const { runSeries } = await import("./live.ts");
      return runSeries({
        ...shared,
        version: version(values.version),
        ...(values.against && { against: version(values.against) }),
        split,
        runs: values.runs ? Number(values.runs) : gateOf(suite).runs,
        ...(values["against-source"] && { againstSource: values["against-source"] }),
      });
    }
    // Loaded here so the other commands need no database client.
    const { runLive } = await import("./live.ts");
    return runLive({
      ...shared,
      version: version(values.version),
      split,
      ...(values.concurrency && { concurrency: Number(values.concurrency) }),
      ...(values.limit && { limit: Number(values.limit) }),
    });
  }
  if (command === "compare") return compare(version(a), version(b), suite);
  if (command === "report") {
    const { writeVersionReport } = await import("./live.ts");
    console.info(writeVersionReport(version(a), suite));
    return 0;
  }
  if (command === "gate") {
    const baseline = values.baseline ? version(values.baseline) : undefined;
    const result = runGate(gateOf(suite), readRecordings(suite), version(a), baseline, suite);
    console.info(gateText(result));
    for (const v of readVoids(suite.root)) {
      console.info(
        `  note  void series ${v.id} (v${v.candidate} against v${v.baseline}, ${v.completedRuns}/${v.plannedRuns} case runs) set aside, not scored`,
      );
    }
    return result.passed ? 0 : 1;
  }
  if (command === "replay") {
    let passed = true;
    for (const each of values.suite ? [suite] : Object.values(SUITES)) {
      const hash = sourceHash(each.workflowDir);
      const result = replay(
        gateOf(each),
        readRecordings(each),
        hash,
        each,
        agentSource(each.workflowDir).model,
      );
      console.info(`${each.workflow}\n${result.lines.join("\n")}`);
      passed &&= result.passed;
    }
    console.info(`replay: ${passed ? "PASS" : "FAIL"}`);
    return passed ? 0 : 1;
  }
  if (command === "promote") {
    if (!a) throw new Error(`promote needs an approval ID\n${USAGE}`);
    // Only a lead's rejected approval can be turned into a case.
    if (suite !== leadSuite) throw new Error("promote reads lead approvals only");
    const { promoteLive } = await import("./live.ts");
    const { candidate, added } = await promoteLive(a);
    console.info(
      `${added ? "added" : "already there"}: ${candidate.key} in datasets/candidates.json`,
    );
    console.info(JSON.stringify(candidate, null, 2));
    return 0;
  }
  console.error(USAGE);
  return 1;
}

process.exitCode = await main(process.argv.slice(2));
