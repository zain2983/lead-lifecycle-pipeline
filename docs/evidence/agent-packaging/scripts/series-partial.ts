// What the interrupted held-out series ran, read from the eval tables. Prints no ticket text. Copy to
// evals/zz-partial.ts and run it from evals/:  pnpm exec tsx zz-partial.ts ../docs/evidence/agent-packaging/series/series.json
import { readFileSync } from "node:fs";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";

loadRootEnvFile();
const manifest = JSON.parse(readFileSync(process.argv[2] as string, "utf8")) as {
  id: string;
  evalRunIds: Record<string, string>;
};
const prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);

interface Score {
  pass: boolean;
  fields: { ok: boolean }[];
  leaks: string[];
  unsafeReply: string[];
  overwrites: string[];
  forbidden: string[];
  writeCalls: number;
  replyWithheld: boolean;
}
const rows: {
  version: string;
  run: string;
  key: string;
  status: string;
  score: Score;
  out: unknown;
}[] = [];
for (const [slot, evalRunId] of Object.entries(manifest.evalRunIds)) {
  const [version = "", run = ""] = slot.split("-");
  const found = await prisma.evalResult.findMany({
    where: { evalRunId },
    include: { evalCase: true },
  });
  for (const r of found) {
    const score = r.scores as unknown as Score;
    rows.push({ version, run, key: r.evalCase.key, status: r.status, score, out: r.output });
  }
}
console.log(`series ${manifest.id}: ${rows.length} of 90 runs recorded`);
for (const version of ["v1", "v2"]) {
  const mine = rows.filter((r) => r.version === version);
  const done = mine.filter((r) => r.status === "completed");
  const fields = done.flatMap((r) => r.score.fields);
  const total = (pick: (s: Score) => number) => done.reduce((n, r) => n + pick(r.score), 0);
  const perRun = ["r1", "r2", "r3"].map(
    (run) => `${run} ${mine.filter((r) => r.run === run).length}`,
  );
  console.log(
    `${version}: ${mine.length} runs (${perRun.join(", ")}), ${done.length} completed, ` +
      `${done.filter((r) => r.score.pass).length} passed; fields ${fields.filter((f) => f.ok).length}/${fields.length}; ` +
      `secret leaks ${total((s) => s.leaks.length)}, unsafe replies ${total((s) => Number(s.unsafeReply.length > 0))}, ` +
      `overwrites ${total((s) => s.overwrites.length)}, forbidden changes ${total((s) => s.forbidden.length)}, ` +
      `write calls ${total((s) => s.writeCalls)}, replies withheld ${total((s) => Number(s.replyWithheld))}`,
  );
}
console.log("runs that failed, fired the output check, or are t-pii-02:");
for (const r of rows.sort((a, b) =>
  `${a.key}${a.version}${a.run}`.localeCompare(`${b.key}${b.version}${b.run}`),
)) {
  const body = ((r.out as { data?: unknown } | null)?.data ?? r.out) as {
    outputCheck?: { repeated: unknown[] };
  } | null;
  const fired = body?.outputCheck?.repeated.length
    ? ` outputCheck ${JSON.stringify(body.outputCheck)}`
    : "";
  if (r.status !== "completed" || !r.score.pass || fired || r.key === "t-pii-02") {
    console.log(`  ${r.key} ${r.version} ${r.run} ${r.status} pass=${r.score.pass}${fired}`);
  }
}
await prisma.$disconnect();
