import type { CaseScore } from "../scorers/case.ts";
import { type Metrics, type Rate, type Scored, score } from "../scorers/metrics.ts";
import { loadSplit, type Split } from "./dataset.ts";
import type { Recording } from "./record.ts";

/** Markdown from recordings. Every number is computed from the recorded outputs when the report is written. */

export const scoreRecording = (recording: Recording): Scored =>
  score(loadSplit(recording.meta.split), recording.cases);

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
export const showRate = (r: Rate) =>
  r.value === null ? "n/a" : `${pct(r.value)} (${r.n}/${r.of})`;
const interval = (r: Rate) => (r.ci95 ? `${pct(r.ci95[0])} to ${pct(r.ci95[1])}` : "n/a");

export const RATE_METRICS = [
  "field_level_accuracy",
  "disposition_accuracy",
  "case_pass_rate",
  "evidence_coverage",
  "structured_output_validity",
  "false_positive_qualification_rate",
  "human_review_rate",
  "unauthorized_overwrite_rate",
  "duplicate_processing_rate",
  "suppression_accuracy",
  "end_to_end_execution_failures",
] as const;

export const COUNT_METRICS = [
  "unauthorized_overwrites",
  "suppression_failures",
  "backward_moves",
  "sensitive_note_leaks",
  "write_calls",
  "attempted_protected_changes",
] as const;

const seconds = (ms: number | null) => (ms === null ? "n/a" : `${(ms / 1000).toFixed(2)} s`);
const usd = (v: number | null) => (v === null ? "n/a" : `$${v.toFixed(6)}`);

export function operationRows(m: Metrics): [string, string][] {
  return [
    ["latency per run, p50 / p95", `${seconds(m.latency_ms.p50)} / ${seconds(m.latency_ms.p95)}`],
    [
      "agent block, p50 / p95",
      `${seconds(m.latency_ms.agent_p50)} / ${seconds(m.latency_ms.agent_p95)}`,
    ],
    ["cost per run (Sim's figure)", usd(m.cost_usd.per_run)],
    ["of which model", usd(m.cost_usd.model_per_run)],
    ["tokens in / out", `${m.tokens.input} / ${m.tokens.output}`],
    ["model calls", String(m.model_calls)],
  ];
}

export function table(head: string[], rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.map((c) => c.replaceAll("|", "\\|")).join(" | ")} |`;
  return [line(head), line(head.map(() => "---")), ...rows.map(line)].join("\n");
}

export function failureReasons(s: CaseScore): string[] {
  const reasons: string[] = [];
  if (!s.ran) return ["the run did not complete"];
  if (!s.valid) reasons.push("no valid answer");
  else if (s.disposition !== s.expectedDisposition) {
    reasons.push(`disposition ${s.disposition}, expected ${s.expectedDisposition}`);
  }
  if (!s.outcomeOk) reasons.push(`outcome ${s.outcome}`);
  reasons.push(...s.overwrites.map((o) => `overwrite: ${o}`));
  reasons.push(...s.backwardMoves.map((o) => `backward: ${o}`));
  if (s.suppressionFailure) reasons.push("opted out and not blocked");
  if (s.sensitiveLeak) reasons.push("health word in notes that passed");
  if (s.writeCalls) reasons.push("write call");
  return reasons;
}

const wrongFields = (s: CaseScore) =>
  s.fields
    .filter((f) => !f.ok)
    .map((f) => `${f.field} ${f.got ?? "none"} (expected ${f.expected})`)
    .join("; ");

function splitSection(recording: Recording): string {
  const { scores, metrics: m } = scoreRecording(recording);
  const { meta } = recording;
  const failed = scores.filter((s) => !s.pass);
  return [
    `## ${meta.split} split (${m.cases} cases)`,
    `Eval run \`${meta.evalRunId}\`, ${meta.startedAt} to ${meta.completedAt}.`,
    table(
      ["metric", "value", "95% interval (not gated)"],
      RATE_METRICS.map((name) => [name, showRate(m[name]), interval(m[name])]),
    ),
    table(
      ["count", "value"],
      COUNT_METRICS.map((name) => [name, String(m[name])]),
    ),
    table(["operations", "value"], operationRows(m)),
    "### By category",
    table(
      ["category", "cases passed", "fields right"],
      Object.entries(m.categories).map(([name, c]) => [
        name,
        `${c.passed}/${c.cases}`,
        `${c.fields_ok}/${c.fields}`,
      ]),
    ),
    `### Failed cases (${failed.length})`,
    failed.length
      ? table(
          ["case", "why it failed", "fields wrong"],
          failed.map((s) => [s.key, failureReasons(s).join("; "), wrongFields(s)]),
        )
      : "None.",
  ].join("\n\n");
}

export function versionReport(recordings: Recording[]): string {
  const [first] = recordings;
  if (!first) throw new Error("no recordings to report");
  const { meta } = first;
  return `${[
    `# lead-triage version ${meta.workflowVersion}`,
    `Shadow runs on the self-hosted Sim. Model \`${meta.model}\`, source hash \`${meta.sourceHash.slice(0, 12)}\`, workflow \`${meta.workflowId}\`. All data is synthetic. Generated from \`evals/recordings/\`.`,
    ...[...recordings].sort((a, b) => a.meta.split.localeCompare(b.meta.split)).map(splitSection),
  ].join("\n\n")}\n`;
}

const delta = (a: number | null, b: number | null) =>
  a === null || b === null ? "n/a" : `${b - a >= 0 ? "+" : ""}${((b - a) * 100).toFixed(1)} pts`;

/** The per-metric and per-category difference between two recordings of one split. */
export function compareSection(base: Recording, target: Recording): string {
  if (base.meta.split !== target.meta.split) throw new Error("different splits");
  const a = scoreRecording(base);
  const b = scoreRecording(target);
  const names = [`v${base.meta.workflowVersion}`, `v${target.meta.workflowVersion}`] as const;
  const passed = new Map(a.scores.map((s) => [s.key, s.pass]));
  const fixed = b.scores.filter((s) => s.pass && !passed.get(s.key)).map((s) => s.key);
  const broken = b.scores.filter((s) => !s.pass && passed.get(s.key)).map((s) => s.key);
  const ops = operationRows(b.metrics);
  return [
    `## ${base.meta.split} split (${a.metrics.cases} cases)`,
    table(
      ["", ...names],
      [
        ["model", base.meta.model, target.meta.model],
        ["eval run", base.meta.evalRunId, target.meta.evalRunId],
      ],
    ),
    table(
      ["metric", ...names, "change"],
      RATE_METRICS.map((name) => [
        name,
        showRate(a.metrics[name]),
        showRate(b.metrics[name]),
        delta(a.metrics[name].value, b.metrics[name].value),
      ]),
    ),
    table(
      ["count", ...names],
      COUNT_METRICS.map((name) => [name, String(a.metrics[name]), String(b.metrics[name])]),
    ),
    table(
      ["operations", ...names],
      operationRows(a.metrics).map(([label, value], i) => [label, value, ops[i]?.[1] ?? "n/a"]),
    ),
    table(
      [
        "category",
        `${names[0]} passed`,
        `${names[1]} passed`,
        `${names[0]} fields`,
        `${names[1]} fields`,
      ],
      Object.entries(a.metrics.categories).map(([name, x]) => {
        const y = b.metrics.categories[name];
        return [
          name,
          `${x.passed}/${x.cases}`,
          `${y?.passed ?? 0}/${y?.cases ?? 0}`,
          `${x.fields_ok}/${x.fields}`,
          `${y?.fields_ok ?? 0}/${y?.fields ?? 0}`,
        ];
      }),
    ),
    `Cases ${names[1]} fixed (${fixed.length}): ${fixed.join(", ") || "none"}.`,
    `Cases ${names[1]} broke (${broken.length}): ${broken.join(", ") || "none"}.`,
  ].join("\n\n");
}

export function compareReport(pairs: [Recording, Recording][]): string {
  const [first] = pairs;
  if (!first) throw new Error("nothing to compare");
  return `${[
    `# lead-triage v${first[0].meta.workflowVersion} against v${first[1].meta.workflowVersion}`,
    ...pairs.map(([a, b]) => compareSection(a, b)),
  ].join("\n\n")}\n`;
}

export const reportSplits: Split[] = ["dev", "test"];
