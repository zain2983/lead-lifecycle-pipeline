// Writes cases.md from evals/recordings: every case, whether each version passed it, and its redacted run log.
// Run from evals/: pnpm exec tsx ../docs/evidence/phase-6/build-case-index.ts, then pnpm lint:fix.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { loadSplit, readRecordings, scoreRecording } from "../../../evals/src/index.ts";

const rows: string[] = [];
const recordings = readRecordings().map((r) => r.recording);
for (const split of ["dev", "test"] as const) {
  const mine = recordings
    .filter((r) => r.meta.split === split)
    .sort((a, b) => a.meta.workflowVersion - b.meta.workflowVersion);
  const scored = mine.map((r) => ({ v: r.meta.workflowVersion, scores: scoreRecording(r).scores }));
  rows.push(
    `## ${split}`,
    "",
    `| case | expected | ${scored.map((s) => `v${s.v}`).join(" | ")} |`,
    `| --- | --- | ${scored.map(() => "---").join(" | ")} |`,
  );
  for (const spec of loadSplit(split)) {
    const cells = scored.map((s) => {
      const c = s.scores.find((x) => x.key === spec.key);
      const mark = c?.pass ? "pass" : `**fail** (${c?.disposition})`;
      return `[${mark}](logs/v${s.v}-${split}/${spec.key}.json)`;
    });
    rows.push(`| ${spec.key} | ${spec.expected.disposition} | ${cells.join(" | ")} |`);
  }
  rows.push("");
}
writeFileSync(
  path.join(import.meta.dirname, "cases.md"),
  `# Every case, by version\n\nEach cell links to the redacted \`GET /api/v2/logs/{runId}\` answer of that run.\n\n${rows.join("\n")}`,
);
