// Runs version 6's policy.js over every recorded proposal: what the quote check would remove, and which labels it
// would change. No model, no Sim.
//   node docs/evidence/v6/offline-check.mjs "$PWD"
// offline-check.txt was made before version 6 ran, from the patch of commit d547157, so it lists versions 1 to 5.
// Run later, it lists the newer recordings too, and uses whatever policy.js the checkout holds.
// A recording of version 5 or 6 holds proposals already filtered; its own `quoteCheck` says what was removed.
import { readdirSync, readFileSync } from "node:fs";

const repo = process.argv[2];
const load = (p) => JSON.parse(readFileSync(`${repo}/${p}`, "utf8"));
const block = (file) => {
  const code = readFileSync(`${repo}/sim/lead-triage/functions/${file}`, "utf8").replace(
    /\$ref\.([a-z0-9]+(?:\.[A-Za-z0-9_]+)*)/g,
    'ref("$1")',
  );
  const f = new Function("ref", code);
  return (o) => f((k) => k.split(".").reduce((v, p) => v?.[p], o));
};
const context = block("context.js"),
  policy = block("policy.js");
for (const folder of readdirSync(`${repo}/evals/recordings`).filter((n) => !n.startsWith(".")))
  for (const file of readdirSync(`${repo}/evals/recordings/${folder}`)) {
    const rec = load(`evals/recordings/${folder}/${file}`);
    const missed = [];
    const specs = new Map(
      load(`evals/datasets/${rec.meta.split}.json`).cases.map((c) => [c.key, c]),
    );
    let quotes = 0,
      failed = 0;
    const down = [];
    for (const run of rec.cases) {
      const p = run.output?.proposal;
      if (!p) continue;
      const ctx = context({ start: { snapshot: specs.get(run.key).snapshot } });
      const r = policy({
        context: { result: ctx },
        validanswer: { passed: true },
        triageagent: {
          triage_disposition: p.triage_disposition,
          extracted: p.extracted,
          rationale: p.rationale,
          confidence: p.confidence,
        },
      });
      quotes += p.extracted.length;
      failed += r.quoteCheck.failed.length;
      for (const q of r.quoteCheck.failed) {
        missed.push(`    ${run.key} ${q.field} ${JSON.stringify(q.evidence)}`);
      }
      if (r.quoteCheck.downgradedFrom) down.push(`${run.key}:${r.quoteCheck.downgradedFrom}`);
    }
    console.log(
      file,
      "quotes",
      quotes,
      "not found",
      failed,
      "downgraded",
      down.length,
      down.join(" "),
    );
    for (const line of missed) console.log(line);
  }
