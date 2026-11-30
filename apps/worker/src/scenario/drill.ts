import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { PrismaClient } from "@repo/db";
import { assertLocalDatabase } from "@repo/queue";
import { createRng } from "@repo/synthetic";
import { type DrillManifest, drillDir } from "../ops/drill-scope.ts";
import { FAULTS, type Fault, SHOWED_STAGE_ID, SIMULATOR_SOURCE_ID, startWorld } from "./world.ts";

/**
 * `pnpm scenario random --seed N` (PLAN Phase 13.7): two weeks of simulated traffic with **one** broken
 * install switched on part-way, for a timed diagnosis. Local database only. The seed fixes which fault and
 * which day; the answer is written where it isn't read by accident (`pnpm scenario reveal`).
 */
export const DRILL_DAYS = 14;
const VISITORS_PER_DAY = 24;
const DAY = 86_400_000;

/** The seed's secret: which install breaks, and on which day (0-based). */
export function drillPlan(seed: number): { fault: Fault; faultFromDay: number } {
  const rng = createRng(seed, "drill");
  return { fault: rng.pick(FAULTS), faultFromDay: rng.int(6, 9) };
}

function brief(manifest: DrillManifest, siteKeys: string[]): string {
  const { seed, from, to } = manifest;
  return `# Drill, seed ${seed}

**Time limit: 2 hours.** Start a clock before reading on.

## The report from the Growth Manager

"The ad platforms show fewer conversions than I expected for part of the period ${from} to ${to}, compared
with what sales is seeing. Is tracking broken? What should I tell the team, and is it safe to keep
spending?"

Sites: ${siteKeys.map((k) => `\`${k}\``).join(" and ")}. All data is synthetic, and HubSpot, Meta and Google
are local fakes.

## What you have

\`\`\`sh
pnpm ops reconcile --drill ${seed} --by-date
pnpm ops trace --drill ${seed} --sample 20
docker exec -i llp-postgres-1 psql -U app -d <database> < sql/diagnostics/06-click-capture-by-day.sql
\`\`\`

- \`access.log\` in this folder: what the web server and the pages saw.
- \`crm-contacts.json\`: the click properties on each mock CRM contact.
- The scenario pages (\`pnpm dev\`, then \`/scenarios/…\`) to reproduce a suspicion in a browser.

## What to write

One QA note (see \`docs/qa/drills/README.md\`): what is wrong, since when, how much is affected, what is
confirmed and what is only suspected, the fix, and go or no-go on spend.

Check yourself only afterwards: \`pnpm scenario reveal --seed ${seed}\`.
`;
}

export async function createDrill(input: {
  prisma: PrismaClient;
  connectionString: string;
  databaseUrl: string;
  seed: number;
  today?: Date;
  days?: number;
  visitorsPerDay?: number;
  log?: (line: string) => void;
}): Promise<{ dir: string; manifest: DrillManifest }> {
  const { prisma, seed, days = DRILL_DAYS, log = () => {} } = input;
  for (const url of [input.databaseUrl, input.connectionString]) {
    try {
      assertLocalDatabase(url);
    } catch {
      throw new Error("a drill writes made-up data: it runs only on a database on localhost");
    }
  }
  const { fault, faultFromDay } = drillPlan(seed);
  const today = new Date(`${(input.today ?? new Date()).toISOString().slice(0, 10)}T00:00:00Z`);
  const firstDay = new Date(today.getTime() - days * DAY);
  const world = await startWorld({
    prisma,
    connectionString: input.connectionString,
    seed,
    firstDay,
  });
  const dir = drillDir(seed);
  try {
    for (let day = 0; day < days; day++) {
      await world.runDay({
        fault: day >= faultFromDay ? fault : null,
        visitors: input.visitorsPerDay ?? VISITORS_PER_DAY,
      });
      log(`day ${day + 1} of ${days} simulated`);
    }
    const contacts: Record<string, unknown> = {};
    const leads = await prisma.lead.findMany({
      where: { hubspotPortalId: world.portalId, hubspotContactId: { not: null } },
      select: { hubspotContactId: true },
      orderBy: { hubspotContactId: "asc" },
    });
    for (const { hubspotContactId } of leads) {
      const id = hubspotContactId as bigint;
      contacts[id.toString()] = await world.readCrm(world.portalId, id);
    }
    const manifest: DrillManifest = {
      seed,
      from: firstDay.toISOString().slice(0, 10),
      to: new Date(today.getTime() - DAY).toISOString().slice(0, 10),
      now: world.clock.now.toISOString(),
      siteIds: world.scope.siteIds,
      portalId: world.portalId.toString(),
      pgBossSchema: world.schema,
      showedStageId: SHOWED_STAGE_ID,
      simulatorSourceId: SIMULATOR_SOURCE_ID,
    };
    const answer = {
      fault,
      since: new Date(firstDay.getTime() + faultFromDay * DAY).toISOString().slice(0, 10),
      scenarioPage: `/scenarios/${fault}/broken`,
    };
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const write = (name: string, text: string) => writeFileSync(path.join(dir, name), text);
    write("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
    write("access.log", `${world.accessLog.join("\n")}\n`);
    write("crm-contacts.json", `${JSON.stringify(contacts, null, 2)}\n`);
    write("brief.md", brief(manifest, [world.sites.saas.key, world.sites.rehab.key]));
    // Encoded only so that listing or searching the folder doesn't give it away.
    write("answer.b64", `${Buffer.from(JSON.stringify(answer)).toString("base64")}\n`);
    return { dir, manifest };
  } finally {
    // The queue schema stays: the reconciliation reads the waiting jobs.
    await world.close({ drop: false });
  }
}
