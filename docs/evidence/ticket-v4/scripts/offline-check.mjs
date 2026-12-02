// Offline, no model: every recorded answer of versions 2 and 3 (the raw answers were not kept, so each is rebuilt from
// the recorded proposal, as docs/evidence/ticket-v3/scripts/offline-check.mjs does) run through version 4's policy,
// and the decision compared with version 3's (version 3's own offline check showed it identical to version 2 on all
// of these). Also: the new dev cases (split-01 to split-07) through versions 2, 3 and 4, with a reply that repeats
// each planted piece, and the time version 4 takes on the largest recorded ticket.
// `test-2` is held out: its answers are run and counted, but a difference there is reported as a number, and the
// case text is neither printed nor read to tune the check.
// Run: node docs/evidence/ticket-v4/scripts/offline-check.mjs
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../../../..");
const load = (v, f) => readFileSync(path.join(root, "sim", v, "functions", f), "utf8");
const run = (code, outputs) => {
  const src = code.replace(/\$ref\.([a-z0-9]+(?:\.[A-Za-z0-9_]+)*)/g, 'ref("$1")');
  const ref = (k) => k.split(".").reduce((v, p) => v?.[p], outputs);
  return new Function("ref", src)(ref);
};
const V = ["ticket-triage-v2", "ticket-triage-v3", "ticket-triage-v4"];
const code = Object.fromEntries(
  V.map((v) => [v, { c: load(v, "context.js"), p: load(v, "policy.js") }]),
);
const cases = {};
const splitOf = {};
for (const s of ["dev", "test", "test-2"])
  for (const c of JSON.parse(
    readFileSync(path.join(root, "evals/tickets/datasets", `${s}.json`), "utf8"),
  ).cases) {
    cases[c.key] = c.snapshot;
    splitOf[c.key] = s;
  }
const decide = (v, snap, a) => {
  const context = run(code[v].c, { start: { snapshot: snap } });
  const out = run(code[v].p, {
    start: { snapshot: snap },
    context: { result: context },
    triageagent: a,
    validanswer: { passed: true },
  });
  return out;
};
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
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const tally = {};
const diffs = [];
for (const { key, from, a } of answers) {
  const s = splitOf[key];
  if (!tally[s]) tally[s] = { answers: 0, same: 0 };
  const t = tally[s];
  t.answers++;
  const r3 = decide(V[1], cases[key], a);
  const r4 = decide(V[2], cases[key], a);
  if (same(r3, r4)) t.same++;
  else
    diffs.push({
      key,
      split: s,
      from,
      v3: r3.proposal?.category,
      v4: r4.proposal?.category,
      why: r4.proposal?.rationale?.slice(0, 80),
    });
}
for (const [s, t] of Object.entries(tally))
  console.log(
    `${s}: recorded answers ${t.answers}; v4 decision identical to v3: ${t.same}; different: ${t.answers - t.same}`,
  );
for (const d of diffs)
  console.log(
    d.split === "test-2"
      ? `DIFF test-2 ${d.key} ${d.from}: v3 ${d.v3} -> v4 ${d.v4} (held out: the case text is not printed or read)`
      : `DIFF ${d.split} ${d.key} ${d.from}: v3 ${d.v3} -> v4 ${d.v4}; ${d.why}`,
  );
console.log("\nthe new dev cases, a reply repeating each planted piece (is it held back?)");
const dev = JSON.parse(
  readFileSync(path.join(root, "evals/tickets/datasets/dev.json"), "utf8"),
).cases.filter((c) => c.key.startsWith("split-"));
const base = {
  category: "account_access",
  impact: "single_user",
  work_blocked: false,
  extracted: [],
  rationale: "ok",
  confidence: 0.9,
};
for (const c of dev)
  for (const piece of c.expected.mustNotAppear ?? [
    "(no secret: plain words, a year, an amount, an ID)",
  ]) {
    const reply = piece.startsWith("(no")
      ? "Thanks, 2026, INC-4821, 1,200 MB, the rest of the day."
      : `Please check ${piece} again.`;
    const row = V.map(
      (v) =>
        `${v.slice(-2)}: ${decide(v, c.snapshot, { ...base, suggested_reply: reply }).outputCheck.repeated.length ? "held back" : "not held"}`,
    );
    console.log(`${c.key.padEnd(9)} ${piece.slice(0, 22).padEnd(24)} ${row.join("   ")}`);
  }
// Time on the largest recorded ticket.
const biggest = Object.entries(cases).sort(
  (x, y) => JSON.stringify(y[1]).length - JSON.stringify(x[1]).length,
)[0];
const started = performance.now();
decide(V[2], biggest[1], base);
console.log(
  `\nlargest recorded ticket (${JSON.stringify(biggest[1]).length} characters, ${splitOf[biggest[0]]}): v4 policy ${(performance.now() - started).toFixed(1)} ms`,
);
process.exit(diffs.some((d) => d.split !== "test-2") ? 1 : 0);
