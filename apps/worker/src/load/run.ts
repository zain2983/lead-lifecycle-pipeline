import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { errorText, loadEnv } from "@repo/core";
import {
  encryptSecret,
  ensureContactProperties,
  HubSpotClient,
  parseEncryptionKey,
  prismaOAuthTokenStore,
  refreshTokenAad,
} from "@repo/crm-hubspot";
import { createPgPool, createPrismaClient, type PrismaClient } from "@repo/db";
import { createBoss, ensureQueues, startBossWithRetry } from "@repo/queue";
import { dateInZone } from "@repo/reconciliation";
import { findRootDir } from "../ops/root.ts";
import { TRIAGE_SOURCE_DEFINITION } from "../scenario/sales.ts";
import type { Platform } from "./contracts.ts";
import { assertLocalOnly, LOAD_PORTAL_ID, loadTestEnv } from "./env.ts";
import { type FaultRates, LOAD_FAULTS, NO_FAULTS } from "./faults.ts";
import * as measure from "./measure.ts";
import { HARNESS_HEADER, MOCK_SERVICE_KEY, type MockStats } from "./mock-platforms.ts";
import { planLoad } from "./plan.ts";
import { formatRun } from "./report.ts";
import { makeSites, seedChanges, seedLeads, windowOf } from "./seed.ts";

/**
 * `pnpm scenario load` (PLAN Phase 14.1): synthetic sessions → leads → HubSpot changes → conversions →
 * sends, through the real queues and workers, on a local Postgres, against the mock contract servers.
 */
export const MAX_WORKERS = 4;
const TICK_MS = 2_000;
const STALL_MS = 5 * 60_000;

export interface LoadArgs {
  events: number;
  seed: number;
  /** Worker processes. */
  workers: number;
  /** Workers per queue in each process. */
  concurrency: number;
  faults: boolean;
  /** Each worker process's HubSpot budget, `requests/milliseconds`. */
  hubspotBudget: string;
  /** Seconds a mock 429 asks for. */
  retryAfter: number;
  /** Where the run's files go, from the repository root. */
  out: string;
}

export interface Stage {
  name: string;
  unit: string;
  units: number;
  seconds: number;
  /** Worker stages: the seconds in which at least one job finished. */
  busySeconds?: number;
}

export interface WorkerReport {
  failures: Record<string, number>;
  messages: Record<string, number>;
  peakRssMb: number;
}

export interface Timed {
  command: string;
  exitCode: number;
  seconds: number;
  peakRssMb: number;
}

export interface LoadResult {
  args: LoadArgs;
  startedAt: string;
  machine: string;
  commit: string;
  faultRates: FaultRates;
  planned: { visits: number; leads: number; conversions: number };
  actual: { sessions: number; leads: number; changes: number; conversions: number };
  window: { from: string; to: string };
  stages: Stage[];
  released: { retries: number; followUps: number };
  jobs: measure.JobStats[];
  perMinute: Awaited<ReturnType<typeof measure.perMinute>>;
  deadLetters: measure.DeadLetterGroup[];
  held: { queue: string; jobs: number }[];
  deliveries: Awaited<ReturnType<typeof measure.deliveryStates>>;
  attempts: Awaited<ReturnType<typeof measure.attemptsByClass>>;
  ledger: Awaited<ReturnType<typeof measure.ledgerTotals>>;
  workers: WorkerReport;
  mock: MockStats;
  sizes: { before: measure.Sizes; after: measure.Sizes; compacted: measure.Sizes };
  commands: Timed[];
  totalSeconds: number;
}

const src = (file: string) => path.join(import.meta.dirname, file);
const say = (line: string) => console.log(`${new Date().toISOString().slice(11, 19)}  ${line}`);
const seconds = (since: number) => Math.round((Date.now() - since) / 100) / 10;

/** Only what a Node process needs from this one: nothing from `.env` reaches a child by accident. */
const baseEnv = () => ({ PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" });

function start(file: string, args: string[], env: Record<string, string>) {
  const child = spawn(process.execPath, ["--import", "tsx", src(file), ...args], {
    env: { ...baseEnv(), ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines: string[] = [];
  const waiting: ((line: string) => void)[] = [];
  createInterface({ input: child.stdout as NonNullable<ChildProcess["stdout"]> }).on(
    "line",
    (line) => {
      const next = waiting.shift();
      if (next) next(line);
      else lines.push(line);
    },
  );
  const exited = new Promise<number>((resolve) => child.on("exit", (code) => resolve(code ?? -1)));
  const line = () =>
    new Promise<string>((resolve, reject) => {
      const found = lines.shift();
      if (found !== undefined) return resolve(found);
      waiting.push(resolve);
      void exited.then((code) => reject(new Error(`${file} exited with ${code}`)));
    });
  return { child, line, exited };
}

/** Start the workers, wait until no job is left to run, stop them and collect their counts. */
async function drain(
  prisma: PrismaClient,
  env: Record<string, string>,
  args: LoadArgs,
  report: WorkerReport,
  released: LoadResult["released"],
): Promise<number> {
  const workers = Array.from({ length: args.workers }, () =>
    start("worker-process.ts", [String(args.concurrency)], env),
  );
  try {
    await Promise.all(workers.map((w) => w.line()));
    const began = Date.now();
    let quiet = 0;
    let done = -1;
    let progressedAt = Date.now();
    let busyUntil = Date.now();
    let ticks = 0;
    while (quiet < 2) {
      await new Promise((resolve) => setTimeout(resolve, TICK_MS));
      if (workers.some((w) => w.child.exitCode !== null)) throw new Error("a worker process died");
      released.retries += await measure.release(prisma, "retry");
      const now = await measure.backlog(prisma);
      if (now.completed !== done) {
        done = now.completed;
        progressedAt = Date.now();
      }
      if (now.active + now.ready > 0) {
        quiet = 0;
        busyUntil = Date.now();
      } else if (now.deferred > 0) {
        quiet = 0;
        released.followUps += await measure.release(prisma, "created");
      } else quiet++;
      if (++ticks % 15 === 0) {
        say(
          `  jobs done ${now.completed}, ready ${now.ready}, active ${now.active}, later ${now.deferred}`,
        );
      }
      if (Date.now() - progressedAt > STALL_MS) {
        throw new Error(`no job finished for ${STALL_MS / 60_000} minutes: ${JSON.stringify(now)}`);
      }
    }
    return Math.round((busyUntil - began) / 100) / 10;
  } finally {
    for (const w of workers) w.child.kill("SIGTERM");
    for (const w of workers) {
      try {
        const counts = JSON.parse(await w.line()) as WorkerReport;
        for (const key of ["failures", "messages"] as const) {
          for (const [name, n] of Object.entries(counts[key])) {
            report[key][name] = (report[key][name] ?? 0) + n;
          }
        }
        report.peakRssMb = Math.max(report.peakRssMb, counts.peakRssMb);
      } catch (error) {
        say(`  a worker left no counts: ${errorText(error)}`);
      }
      await w.exited;
    }
  }
}

/** Run one `pnpm ops` command as its own process under `/usr/bin/time`, for its time and peak memory. */
export async function timedOps(
  argv: string[],
  env: Record<string, string>,
  label = `ops ${argv.join(" ")}`,
): Promise<Timed> {
  const mac = process.platform === "darwin";
  const began = Date.now();
  const child = spawn(
    "/usr/bin/time",
    [mac ? "-l" : "-v", process.execPath, "--import", "tsx", src("../cli/ops.ts"), ...argv],
    {
      cwd: path.dirname(src("..")),
      env: { ...baseEnv(), ...env },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const exitCode = await new Promise<number>((resolve) =>
    child.on("exit", (code) => resolve(code ?? -1)),
  );
  // macOS reports bytes, GNU time kilobytes.
  const found = mac
    ? Number(/(\d+)\s+maximum resident set size/.exec(stderr)?.[1]) / 1024 / 1024
    : Number(/Maximum resident set size \(kbytes\): (\d+)/.exec(stderr)?.[1]) / 1024;
  if (exitCode !== 0) say(`  ${label} exited ${exitCode}: ${errorText(stderr.slice(0, 600))}`);
  return { command: label, exitCode, seconds: seconds(began), peakRssMb: Math.round(found) };
}

export async function runLoad(args: LoadArgs): Promise<LoadResult> {
  const root = findRootDir();
  const database = loadEnv(["database", "databaseDirect"]);
  // Before anything is read or written.
  assertLocalOnly(database.DATABASE_URL, database.DIRECT_URL, []);
  const began = Date.now();
  const pool = createPgPool(database.DATABASE_URL, { max: 12, applicationName: "load:harness" });
  const prisma = createPrismaClient(pool);
  let mock: ReturnType<typeof start> | undefined;
  try {
    const boss = await startBossWithRetry(() =>
      createBoss({ mode: "vercel", connectionString: database.DIRECT_URL, overrides: { max: 10 } }),
    );
    try {
      await ensureQueues(boss);
      const [used] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT ((SELECT count(*) FROM lead) + (SELECT count(*) FROM attribution_session)
              + (SELECT count(*) FROM crm_event) + (SELECT count(*) FROM pgboss.job))::int AS n`;
      if (used?.n !== 0) {
        throw new Error(
          "load: the database already holds data. A load run needs an empty, migrated local database " +
            "(docs/evidence/phase-14/load.md shows how to make one).",
        );
      }
      const sizeBefore = await measure.sizes(prisma);

      mock = start("mock-process.ts", [String(args.seed), String(args.retryAfter)], {});
      const { urls } = JSON.parse(await mock.line()) as { urls: Record<Platform, string> };
      const encryptionKey = randomBytes(32).toString("base64");
      const env = loadTestEnv({
        databaseUrl: database.DATABASE_URL,
        directUrl: database.DIRECT_URL,
        urls,
        encryptionKey,
        hubspotRateLimit: args.hubspotBudget,
      });
      await prismaOAuthTokenStore(prisma).save({
        portalId: LOAD_PORTAL_ID,
        refreshToken: encryptSecret(
          "mock-refresh-token",
          parseEncryptionKey(encryptionKey),
          refreshTokenAad(LOAD_PORTAL_ID),
        ),
        scopes: [],
        accessTokenExpiresAt: null,
      });
      const hubspot = new HubSpotClient({
        token: MOCK_SERVICE_KEY,
        baseUrl: urls.hubspot,
        rateLimit: { maxRequests: 1_000_000, windowMs: 1 },
        fetch: (input, init) => {
          const headers = new Headers(init?.headers);
          headers.set(HARNESS_HEADER, "1");
          return fetch(input, { ...init, headers });
        },
      });
      await ensureContactProperties(hubspot);
      await ensureContactProperties(hubspot, { definitions: [TRIAGE_SOURCE_DEFINITION] });
      const faultRates = args.faults ? LOAD_FAULTS : NO_FAULTS;
      await fetch(`${urls.hubspot}/__mock/faults`, {
        method: "POST",
        body: JSON.stringify(faultRates),
      });

      const plan = planLoad(args.events, args.seed);
      say(
        `plan: ${plan.visits.length} visits, ${plan.leads} leads, ${plan.conversions} conversions (seed ${args.seed})`,
      );
      const now = new Date();
      const stages: Stage[] = [];
      const workers: WorkerReport = { failures: {}, messages: {}, peakRssMb: 0 };
      const released = { retries: 0, followUps: 0 };
      const progress = (what: string) => (done: number, total: number) => {
        if (done % 5_000 === 0) say(`  ${what} ${done}/${total}`);
      };
      const deps = { prisma, boss, seed: args.seed, now, concurrency: 8 };
      const finished = async () => (await measure.backlog(prisma)).completed;

      say("stage 1: visits and forms (intake)");
      let at = Date.now();
      const sites = await makeSites(prisma, args.seed);
      const seeded = await seedLeads({ ...deps, progress: progress("visits") }, plan, sites);
      stages.push({
        name: "intake: visits and forms",
        unit: "visits",
        units: plan.visits.length,
        seconds: seconds(at),
      });

      say("stage 2: workers drain the contact upserts and website leads");
      const workStage = async (name: string) => {
        const before = await finished();
        const from = new Date();
        const took = await drain(prisma, env, args, workers, released);
        stages.push({
          name,
          unit: "jobs",
          units: (await finished()) - before,
          seconds: took,
          busySeconds: await measure.busySeconds(prisma, from, new Date()),
        });
      };
      await workStage("workers: contact upserts and website lead sends");

      say("stage 3: sales changes in the mock HubSpot, then their webhooks (intake)");
      at = Date.now();
      const sales = await seedChanges(
        { ...deps, hubspot, progress: progress("leads worked") },
        seeded.leads,
      );
      stages.push({
        name: "intake: HubSpot changes",
        unit: "changes",
        units: sales.changes,
        seconds: seconds(at),
      });

      say("stage 4: workers drain the conversions");
      await workStage("workers: stage conversions, sends and status polls");

      say("measuring");
      const jobs = await measure.jobStats(prisma);
      const perMinute = await measure.perMinute(prisma);
      const deadLetters = await measure.deadLetters(prisma);
      const held = await measure.heldJobs(prisma);
      const deliveries = await measure.deliveryStates(prisma);
      const attempts = await measure.attemptsByClass(prisma);
      const ledger = await measure.ledgerTotals(prisma);
      const mockStats = (await (await fetch(`${urls.hubspot}/__mock/stats`)).json()) as MockStats;
      const conversions = await prisma.conversionEvent.count();
      const sizeAfter = await measure.sizes(prisma);

      const { start: first, end } = windowOf(now);
      const window = { from: dateInZone(first, "UTC"), to: dateInZone(end, "UTC") };
      const out = path.resolve(root, args.out);
      mkdirSync(out, { recursive: true });
      const file = (name: string) => path.join(out, `run-${args.seed}-${name}`);
      const commands: Timed[] = [];
      say("reconciliation, in its own process");
      const range = ["--from", window.from, "--to", window.to];
      commands.push(
        await timedOps(
          ["reconcile", ...range, "--out", file("reconcile.md")],
          env,
          "ops reconcile",
        ),
      );
      say("trace, in its own process");
      commands.push(
        await timedOps(
          ["trace", "--sample", "10", ...range, "--read-crm", "--out", file("trace.md")],
          env,
          "ops trace --sample 10 --read-crm",
        ),
      );
      await prisma.$executeRawUnsafe("VACUUM (FULL, ANALYZE)");
      const compacted = await measure.sizes(prisma);

      const result: LoadResult = {
        args,
        startedAt: new Date(began).toISOString(),
        machine: `${os.cpus()[0]?.model}, ${os.cpus().length} CPUs, ${Math.round(os.totalmem() / 2 ** 30)} GB, Node ${process.version}`,
        commit: gitHead(root),
        faultRates,
        planned: { visits: plan.visits.length, leads: plan.leads, conversions: plan.conversions },
        actual: {
          sessions: seeded.sessions,
          leads: seeded.submissions,
          changes: sales.changes,
          conversions,
        },
        window,
        stages,
        released,
        jobs,
        perMinute,
        deadLetters,
        held,
        deliveries,
        attempts,
        ledger,
        workers,
        mock: mockStats,
        sizes: { before: sizeBefore, after: sizeAfter, compacted },
        commands,
        totalSeconds: seconds(began),
      };
      writeFileSync(file("result.json"), `${JSON.stringify(result, null, 2)}\n`);
      writeFileSync(file("summary.md"), formatRun(result));
      say(`done in ${result.totalSeconds} s: ${file("summary.md")}`);
      return result;
    } finally {
      await boss.stop({ timeout: 2_000 });
    }
  } finally {
    mock?.child.kill("SIGTERM");
    await prisma.$disconnect();
    await pool.end();
  }
}

function gitHead(root: string): string {
  try {
    const dotGit = path.join(root, ".git");
    // A worktree's .git is a file naming its git directory.
    const text = readFileSync(dotGit, "utf8").replace("gitdir: ", "").trim();
    const head = readFileSync(path.join(text, "HEAD"), "utf8").trim();
    if (!head.startsWith("ref: ")) return head.slice(0, 7);
    const common = path.resolve(text, readFileSync(path.join(text, "commondir"), "utf8").trim());
    return readFileSync(path.join(common, head.slice(5)), "utf8").slice(0, 7);
  } catch {
    return "unknown";
  }
}
