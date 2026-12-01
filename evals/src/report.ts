import type { CaseScore } from "../scorers/case.ts";
import {
  type MajorityCase,
  majorityCases,
  majorityCategories,
  meanRate,
} from "../scorers/majority.ts";
import { type Metrics, type Rate, type Scored, score } from "../scorers/metrics.ts";
import { loadSplit, type Split } from "./dataset.ts";
import type { Recording } from "./record.ts";

/** Markdown from recordings. Every number is computed from the recorded outputs when the report is written. */

/**
 * A dev recording is scored on the cases it ran: the dev set may have grown since (the gate refuses a candidate
 * that hasn't run them all). The held-out split is always scored whole.
 */
export function scoreRecording(recording: Recording): Scored {
  const { split } = recording.meta;
  const ran = new Set(recording.cases.map((c) => c.key));
  const specs = loadSplit(split).filter((spec) => split === "test" || ran.has(spec.key));
  return score(specs, recording.cases);
}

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

const runName = ({ meta }: Recording) =>
  meta.series ? `, run ${meta.series.run} of ${meta.series.of}` : "";

function splitSection(recording: Recording): string {
  const { scores, metrics: m } = scoreRecording(recording);
  const { meta } = recording;
  const failed = scores.filter((s) => !s.pass);
  return [
    `## ${meta.split} split (${m.cases} cases)${runName(recording)}`,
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
    ...SPLIT_ORDER.flatMap((split) => {
      const runs = recordings
        .filter((r) => r.meta.split === split)
        .sort((a, b) => (a.meta.series?.run ?? 0) - (b.meta.series?.run ?? 0));
      return [...(runs.length > 1 ? [majoritySection(runs)] : []), ...runs.map(splitSection)];
    }),
  ].join("\n\n")}\n`;
}

const SPLIT_ORDER: Split[] = ["dev", "test"];

const scoredRuns = (recordings: Recording[]) => recordings.map(scoreRecording);

const meanOf = (
  metrics: Metrics[],
  pick: "field_level_accuracy" | "case_pass_rate" | "disposition_accuracy",
) => {
  const { value, n, of } = meanRate(metrics, pick);
  return value === null ? "n/a" : `${pct(value)} (${n}/${of})`;
};

const majorityRows = (cases: MajorityCase[]): [string, string][] => {
  const fields = cases.flatMap((c) => c.fields);
  return [
    ["cases passed on the majority", `${cases.filter((c) => c.pass).length}/${cases.length}`],
    [
      "disposition right on the majority",
      `${cases.filter((c) => c.disposition === c.expectedDisposition).length}/${cases.length}`,
    ],
    ["fields right on the majority", `${fields.filter((f) => f.ok).length}/${fields.length}`],
  ];
};

const doubleRuns = (m: Metrics) => String(m.duplicate_processing_rate.n);

/** One row per run, then the mean. */
function runTable(sets: Recording[][]): string {
  const rows = sets.flatMap((recordings) => {
    const metrics = scoredRuns(recordings).map((s) => s.metrics);
    const version = `v${recordings[0]?.meta.workflowVersion}`;
    return [
      ...metrics.map((m, i) => [
        version,
        String(i + 1),
        showRate(m.case_pass_rate),
        showRate(m.field_level_accuracy),
        showRate(m.disposition_accuracy),
        String(COUNT_METRICS.slice(0, 5).reduce((n, name) => n + m[name], 0)),
        doubleRuns(m),
        String(m.end_to_end_execution_failures.n),
      ]),
      [
        version,
        "mean",
        meanOf(metrics, "case_pass_rate"),
        meanOf(metrics, "field_level_accuracy"),
        meanOf(metrics, "disposition_accuracy"),
        "",
        "",
        "",
      ],
    ];
  });
  return table(
    [
      "version",
      "run",
      "cases passed",
      "field accuracy",
      "disposition",
      "unsafe outcomes",
      "double runs",
      "did not complete",
    ],
    rows,
  );
}

const answers = (c: MajorityCase | undefined) =>
  c ? `${c.dispositions.map((d) => d ?? "none").join(", ")} (${c.passes}/${c.runs} pass)` : "n/a";

/** Cases where some run failed the case, or the runs of a version disagree. */
function unsteady(sets: MajorityCase[][], names: string[]): string {
  const keys = (sets[0] ?? []).filter((first) =>
    sets.some((cases) => {
      const c = cases.find((x) => x.key === first.key);
      return c && (c.passes < c.runs || new Set(c.dispositions).size > 1);
    }),
  );
  if (!keys.length) return "Every run of every case passed with the same disposition.";
  return table(
    ["case", "expected", ...names.map((n) => `${n} answers by run`)],
    keys.map((first) => [
      first.key,
      first.expectedDisposition,
      ...sets.map((cases) => answers(cases.find((c) => c.key === first.key))),
    ]),
  );
}

function majoritySection(recordings: Recording[]): string {
  const [first] = recordings;
  const cases = majorityCases(scoredRuns(recordings));
  return [
    `## ${first?.meta.split} split, ${recordings.length} runs read together`,
    runTable([recordings]),
    table(["majority", "value"], majorityRows(cases)),
    unsteady([cases], [`v${first?.meta.workflowVersion}`]),
  ].join("\n\n");
}

/** Two versions' repeated runs of one split, compared on the majority and the mean. */
export function compareRuns(base: Recording[], target: Recording[]): string {
  const sets = [base, target];
  const names = sets.map((r) => `v${r[0]?.meta.workflowVersion}`);
  const [a = [], b = []] = sets.map((r) => majorityCases(scoredRuns(r)));
  const [ma = [], mb = []] = sets.map((r) => scoredRuns(r).map((s) => s.metrics));
  const mine = new Map(b.map((c) => [c.key, c]));
  const changed = a.flatMap((before) => {
    const after = mine.get(before.key);
    if (!after) return [];
    const fields = before.fields.flatMap((f, i) =>
      f.ok === after.fields[i]?.ok
        ? []
        : [`${f.field} ${f.ok ? "right -> wrong" : "wrong -> right"}`],
    );
    const same = before.pass === after.pass && before.disposition === after.disposition;
    if (same && !fields.length) return [];
    const show = (c: MajorityCase) =>
      `${c.disposition ?? "no majority"}, ${c.pass ? "pass" : "FAIL"}`;
    return [[before.key, show(before), show(after), fields.join("; ")]];
  });
  const categories = majorityCategories(b);
  const split = base[0]?.meta.split;
  const [rowsA, rowsB] = [majorityRows(a), majorityRows(b)];
  return [
    `## ${split} split (${a.length} cases), ${base.length} run(s) of ${names[0]} against ${target.length} of ${names[1]}`,
    table(
      ["version", "run", "model", "eval run", "series"],
      sets.flatMap((r) =>
        r.map(({ meta }) => [
          `v${meta.workflowVersion}`,
          String(meta.series?.run ?? 1),
          meta.model,
          meta.evalRunId,
          meta.series?.id ?? "none",
        ]),
      ),
    ),
    runTable(sets),
    table(
      ["majority", ...names],
      [
        ...rowsA.map(([label, value], i) => [label, value, rowsB[i]?.[1] ?? "n/a"]),
        [
          "mean field accuracy",
          meanOf(ma, "field_level_accuracy"),
          meanOf(mb, "field_level_accuracy"),
        ],
      ],
    ),
    table(
      ["category", `${names[0]} passed`, `${names[1]} passed`],
      Object.entries(majorityCategories(a)).map(([name, x]) => {
        const y = categories[name];
        return [name, `${x.passed}/${x.cases}`, `${y?.passed ?? 0}/${y?.cases ?? 0}`];
      }),
    ),
    `### Cases whose majority differs (${changed.length})`,
    changed.length ? table(["case", names[0] ?? "", names[1] ?? "", "fields"], changed) : "None.",
    "### Cases with a failed run or differing answers",
    unsteady([a, b], names),
  ].join("\n\n");
}

const delta = (a: number | null, b: number | null) =>
  a === null || b === null ? "n/a" : `${b - a >= 0 ? "+" : ""}${((b - a) * 100).toFixed(1)} pts`;

/** The per-metric and per-category difference between two recordings of one split. */
export function compareSection(base: Recording, target: Recording): string {
  if (base.meta.split !== target.meta.split) throw new Error("different splits");
  // Two dev recordings made at different times may not hold the same cases: only shared ones are compared.
  const keys = (r: Recording) => new Set(r.cases.map((c) => c.key));
  const [inBase, inTarget] = [keys(base), keys(target)];
  const only = (r: Recording, other: Set<string>) =>
    r.cases.map((c) => c.key).filter((key) => !other.has(key));
  const shared = (r: Recording, other: Set<string>): Recording =>
    r.meta.split === "dev" ? { ...r, cases: r.cases.filter((c) => other.has(c.key)) } : r;
  const a = scoreRecording(shared(base, inTarget));
  const b = scoreRecording(shared(target, inBase));
  const names = [`v${base.meta.workflowVersion}`, `v${target.meta.workflowVersion}`] as const;
  const passed = new Map(a.scores.map((s) => [s.key, s.pass]));
  const fixed = b.scores.filter((s) => s.pass && !passed.get(s.key)).map((s) => s.key);
  const broken = b.scores.filter((s) => !s.pass && passed.get(s.key)).map((s) => s.key);
  const ops = operationRows(b.metrics);
  const unshared = [
    [names[0], only(base, inTarget)] as const,
    [names[1], only(target, inBase)] as const,
  ].flatMap(([name, list]) =>
    list.length ? [`Left out, run by ${name} only (${list.length}): ${list.join(", ")}.`] : [],
  );
  return [
    `## ${base.meta.split} split (${a.metrics.cases} cases)`,
    ...unshared,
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

/** Each pair is the base's and the target's runs of one split: one recording each, or a series. */
export function compareReport(pairs: [Recording[], Recording[]][]): string {
  const [first] = pairs[0] ?? [];
  const [base] = first ?? [];
  const target = pairs[0]?.[1][0];
  if (!base || !target) throw new Error("nothing to compare");
  return `${[
    `# lead-triage v${base.meta.workflowVersion} against v${target.meta.workflowVersion}`,
    ...pairs.map(([a, b]) => {
      const [x, y] = [a[0], b[0]];
      if (!x || !y) throw new Error("nothing to compare");
      return a.length > 1 || b.length > 1 ? compareRuns(a, b) : compareSection(x, y);
    }),
  ].join("\n\n")}\n`;
}

export const reportSplits: Split[] = ["dev", "test"];
