// Evidence for Phase 4: the real local worker (`pnpm --filter @repo/worker start`) and the real CLIs
// against the local Postgres. **HubSpot is two local fakes (a token endpoint and the CRM API), so nothing
// here is a HubSpot response.** No `conversion-*` consumer exists before Phase 10, so this script stands in
// for it (fetch, then fail or complete). The jobs it sends override `retryLimit` to 1 and the delay to 1 s,
// so a job dead-letters in seconds instead of 2 to 3 hours. Run after 03-webhook-routing.sh:
//
//   pnpm --filter @repo/worker exec tsx ../../docs/evidence/phase-4/queue-demo.ts \
//     > docs/evidence/phase-4/04-worker-dlq-replay-stop.txt
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { loadRootEnvFile } from "../../../packages/core/src/dotenv.ts";
import { loadEnv } from "../../../packages/core/src/index.ts";
import {
  encryptSecret,
  prismaOAuthTokenStore,
  refreshTokenAad,
} from "../../../packages/crm-hubspot/src/index.ts";
import {
  startFakeHubSpot,
  startFakeTokenServer,
  syntheticTokenResponse,
} from "../../../packages/crm-hubspot/src/testing/index.ts";
import { createPrismaClient } from "../../../packages/db/src/index.ts";
import {
  APP_QUEUES,
  CONVERSION_META_QUEUE,
  contactKey,
  createBoss,
  TRIAGE_QUEUE,
} from "../../../packages/queue/src/index.ts";

const root = path.resolve(import.meta.dirname, "../../..");
loadRootEnvFile(import.meta.dirname);
const { DATABASE_URL, DIRECT_URL } = loadEnv(["database", "databaseDirect"]);
for (const url of [DATABASE_URL, DIRECT_URL]) {
  if (new URL(url).hostname !== "localhost") throw new Error("local database only");
}
const portalId = 900000002n;
const key = randomBytes(32);
const step = (title: string) => console.log(`\n=== ${title}`);
const now = () => new Date().toISOString();

// --- Fake HubSpot ---------------------------------------------------------------------------------
const issued: string[] = [];
const tokenServer = await startFakeTokenServer((request) => {
  const accessToken = `offline-access-token-${issued.length + 1}`;
  issued.push(accessToken);
  return {
    status: 200,
    body: syntheticTokenResponse({
      access_token: accessToken,
      hub_id: Number(portalId),
      refresh_token: request.form.get("refresh_token"),
    }),
  };
});
const hubspot = await startFakeHubSpot({
  token: "no-service-key-in-this-run",
  acceptToken: (token) => issued.includes(token),
});
const contact = (n: number) =>
  hubspot.mutate.addContact(
    { email: `phase4.demo.${n}@example.com`, firstname: "Demo", lastname: `Contact${n}` },
    String(620000000000 + n),
  );
const [failing, later, slow] = [contact(1), contact(1_000), contact(3)];
// A proxy in front of the fake that makes one contact's read take 8 s, for the stop in step 7.
const proxy = createServer(async (req, res) => {
  if (req.url?.includes(`/contacts/${slow}`)) await sleep(8_000);
  const answer = await fetch(`${hubspot.url}${req.url}`, {
    headers: { authorization: req.headers.authorization ?? "" },
  });
  res.writeHead(answer.status, { "content-type": "application/json" });
  res.end(await answer.text());
});
await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));

const env = {
  ...process.env,
  HUBSPOT_CLIENT_ID: "offline-client-0001",
  HUBSPOT_CLIENT_SECRET: "offline-client-secret-0001",
  HUBSPOT_OAUTH_TOKEN_URL: tokenServer.url,
  HUBSPOT_API_BASE_URL: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
  TOKEN_ENCRYPTION_KEY: key.toString("base64"),
};

const prisma = createPrismaClient(DATABASE_URL);
await prisma.lead.deleteMany({ where: { hubspotPortalId: portalId } });
await prismaOAuthTokenStore(prisma).save({
  portalId,
  refreshToken: encryptSecret("na1-offline-refresh-0001", key, refreshTokenAad(portalId)),
  scopes: ["oauth", "crm.objects.contacts.read"],
  accessTokenExpiresAt: null,
});
const boss = createBoss({ mode: "vercel", connectionString: DIRECT_URL });
await boss.start();

/** The real CLI, in a child process, with its output as printed. */
async function ops(...args: string[]) {
  console.log(`$ pnpm ops ${args.join(" ")}`);
  const result = spawnSync("pnpm", ["--silent", "ops", ...args], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  const out = `${result.stdout}${result.stderr}`
    .split("\n")
    .filter((l) => l && !l.startsWith("$ "));
  console.log(out.join("\n"));
  console.log(`[exit ${result.status}]`);
}

async function until(what: string, check: () => unknown, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(250);
  }
}
const stateOf = async (queue: string, id: string) => (await boss.findJobs(queue, { id }))[0]?.state;

const quick = { retryLimit: 1, retryDelay: 1, retryBackoff: false };
async function triageJob(contactId: string, crmEventId: number) {
  const id = await boss.send(
    TRIAGE_QUEUE,
    {
      crmEventId: String(crmEventId),
      dedupeKey: `v1:demo-${crmEventId}`,
      portalId: String(portalId),
      contactId,
      occurredAt: now(),
    },
    { singletonKey: contactKey(portalId, contactId), ...quick },
  );
  return id as string;
}
async function conversionJob(contactId: string, n: number) {
  const id = await boss.send(
    CONVERSION_META_QUEUE,
    { demo: true, n },
    { singletonKey: contactKey(portalId, contactId), ...quick },
  );
  return id as string;
}

step(
  `0. commit ${spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim()}, ${now()}, database phase4 on localhost:5433`,
);

// The fake answers contact 1's read with a 400, twice: both attempts of its first triage job fail.
hubspot.failNext(
  { path: new RegExp(`/contacts/${failing}$`) },
  {
    status: 400,
    body: { status: "error", message: "fake: this read fails twice", category: "VALIDATION_ERROR" },
  },
  2,
);
const poison = await triageJob(failing, 9100000001);
const behind = await triageJob(failing, 9100000002);
const held = await conversionJob(later, 1);
const waiting = await conversionJob(later, 2);
step(
  "1. Sent: two triage jobs for one contact (the first will fail twice), two conversion-meta jobs for another",
);
console.log(JSON.stringify({ triage: { poison, behind }, "conversion-meta": { held, waiting } }));
console.log("Stand-in conversion consumer: fails the head job twice.");
for (let attempt = 0; attempt < 2; attempt++) {
  await until("conversion head ready", async () => {
    const [job] = await boss.fetch(CONVERSION_META_QUEUE);
    if (!job) return false;
    await boss.fail(CONVERSION_META_QUEUE, job, { message: "stand-in: destination answered 500" });
    console.log(`  attempt ${attempt + 1}: failed ${job.id}`);
    return true;
  });
}

step("2. Before the worker starts");
await ops("queues");

step("3. The worker: pnpm --filter @repo/worker start");
function startWorker() {
  const child = spawn("pnpm", ["--silent", "--filter", "@repo/worker", "start"], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines: string[] = [];
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk: Buffer) => {
      for (const line of chunk
        .toString()
        .split("\n")
        .filter((l) => l && !l.startsWith("$ "))) {
        lines.push(line);
        console.log(`  worker | ${line}`);
      }
    });
  }
  const exited = new Promise<string>((resolve) =>
    child.on("close", (code, signal) => resolve(`exit code ${code}, signal ${signal}`)),
  );
  return { child, lines, exited };
}
const first = startWorker();
await until(
  "the job behind the poison one",
  async () => (await stateOf(TRIAGE_QUEUE, behind)) === "completed",
);

step("4. After the dead-letters: triage released (the next job ran), conversion-meta held");
await ops("queues");

step("5. Replay: dry runs, then the real thing");
await ops("replay", "--queue", "conversion-meta", "--since", "1h", "--dry-run");
await ops("replay", "--queue", "triage", "--since", "1h", "--dry-run");
await ops("replay", "--queue", "conversion-meta", "--since", "1h");
await ops("replay", "--queue", "triage", "--since", "1h");
await ops("replay", "--queue", "triage", "--since", "1h");
console.log("Stand-in conversion consumer, cause fixed: completes what it fetches, in order.");
for (const _ of [held, waiting]) {
  await until("conversion job ready", async () => {
    const [job] = await boss.fetch(CONVERSION_META_QUEUE);
    if (!job) return false;
    await boss.complete(CONVERSION_META_QUEUE, job);
    console.log(
      `  completed ${job.id}${job.id === held ? " (the replayed one)" : job.id === waiting ? " (the one that waited)" : ""}`,
    );
    return true;
  });
}
await until(
  "the replayed triage job",
  async () => (await stateOf(TRIAGE_QUEUE, poison)) === "completed",
);

step("6. After the replay");
await ops("queues");

step("7. SIGTERM while a job is running (its contact read takes 8 s)");
const running = await triageJob(slow, 9100000003);
await until(
  "the slow job to be active",
  async () => (await stateOf(TRIAGE_QUEUE, running)) === "active",
);
await sleep(1_000);
console.log(
  `${now()} job ${running} is ${await stateOf(TRIAGE_QUEUE, running)}; sending SIGTERM to the pnpm process`,
);
first.child.kill("SIGTERM");
const firstExit = await first.exited;
console.log(`${now()} worker process ended: ${firstExit}`);
await sleep(500);
console.log(`job ${running} is now ${await stateOf(TRIAGE_QUEUE, running)}`);

step("8. SIGINT to an idle worker");
const second = startWorker();
await until("ready", () => second.lines.some((l) => l.includes("worker ready")));
await sleep(500);
console.log(`${now()} sending SIGINT`);
second.child.kill("SIGINT");
const secondExit = await second.exited;
console.log(`${now()} worker process ended: ${secondExit}`);
const left = spawnSync("pgrep", ["-f", "src/index.ts"], { encoding: "utf8" }).stdout.trim();
console.log(`worker processes left: ${left || "none"}`);

step("9. One sweep, as sweeper.yml runs it (local database)");
await ops("sweep", "--once", "--budget", "30");

// Clean up this script's rows and jobs.
for (const queue of APP_QUEUES) {
  await boss.deleteAllJobs(queue.name);
  await boss.deleteAllJobs(queue.options.deadLetter);
}
await prisma.crmEvent.deleteMany({ where: { portalId: { in: [portalId, 900000001n] } } });
await prisma.lead.deleteMany({ where: { hubspotPortalId: portalId } });
await prisma.oAuthToken.deleteMany({ where: { portalId } });
await boss.stop();
await prisma.$disconnect();
await hubspot.close();
await tokenServer.close();
proxy.close();
