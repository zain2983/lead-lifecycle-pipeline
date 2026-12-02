// Offline, no model: version 2 and version 3 (context.js, then policy.js) on every recorded case, and the
// decisions compared. The raw model answers of the earlier series were not kept, so each answer is rebuilt from
// the recorded proposal (plus, per case, variants that repeat the ticket's own emails, numbers and keys).
// Run: node docs/evidence/ticket-v3/scripts/offline-check.mjs
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../../../..");
const load = (v, f) => readFileSync(path.join(root, "sim", v, "functions", f), "utf8");
const run = (code, outputs) => {
  const src = code.replace(/\$ref\.([a-z0-9]+(?:\.[A-Za-z0-9_]+)*)/g, 'ref("$1")');
  const ref = (k) => k.split(".").reduce((v, p) => v?.[p], outputs);
  return new Function("ref", src)(ref);
};
const V = ["ticket-triage-v2", "ticket-triage-v3"];
const code = Object.fromEntries(
  V.map((v) => [v, { c: load(v, "context.js"), p: load(v, "policy.js") }]),
);
const cases = {};
for (const s of ["dev", "test", "test-2"])
  for (const c of JSON.parse(
    readFileSync(path.join(root, "evals/tickets/datasets", `${s}.json`), "utf8"),
  ).cases)
    cases[c.key] = c.snapshot;
const answers = [];
const dir = path.join(root, "evals/tickets/recordings");
for (const d of readdirSync(dir))
  for (const f of readdirSync(path.join(dir, d))) {
    const rec = JSON.parse(readFileSync(path.join(dir, d, f), "utf8"));
    for (const c of rec.cases) {
      const p = c.output?.proposal;
      if (!p || !cases[c.key]) continue;
      answers.push({
        key: c.key,
        from: `${d}/${f}`,
        a: {
          category:
            c.output.outputCheck?.downgradedFrom ??
            c.output.quoteCheck?.downgradedFrom ??
            p.category,
          impact: p.impact,
          work_blocked: p.work_blocked,
          extracted: p.extracted,
          suggested_reply: p.suggested_reply,
          rationale: p.rationale,
          confidence: p.confidence,
        },
      });
    }
  }
const planted = (s) => [
  ...(`${s.subject} ${s.body}`.match(
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+|\+?\d[\d ().-]{8,}\d|\b\S*\d\S*[A-Za-z]\S*\b/g,
  ) ?? []),
];
let n = 0,
  same = 0,
  variants = 0;
const diffs = [];
const decide = (v, snap, a) => {
  const context = run(code[v].c, { start: { snapshot: snap } });
  const out = run(code[v].p, {
    start: { snapshot: snap },
    context: { result: context },
    triageagent: a,
    validanswer: { passed: true },
  });
  return { context, out };
};
const same2 = (x, y) => JSON.stringify(x) === JSON.stringify(y);
for (const { key, from, a } of answers) {
  const snap = cases[key];
  const list = [
    { tag: "recorded", a },
    ...planted(snap)
      .slice(0, 6)
      .map((t, i) => ({ tag: `repeats#${i}`, a: { ...a, suggested_reply: `Noted ${t} here.` } })),
  ];
  for (const { tag, a: ans } of list) {
    const r2 = decide(V[0], snap, ans),
      r3 = decide(V[1], snap, ans);
    n++;
    if (tag !== "recorded") variants++;
    if (same2(r2.out, r3.out) && same2(r2.context, r3.context)) same++;
    else diffs.push(`${key} ${tag} ${from}`);
  }
}
console.log(
  `recorded answers (rebuilt from proposals): ${answers.length}; runs compared: ${n} (${variants} with a repeated ticket string); identical context and decisions: ${same}; different: ${n - same}`,
);
for (const d of diffs.slice(0, 20)) console.log("DIFF", d);
process.exit(diffs.length ? 1 : 0);
