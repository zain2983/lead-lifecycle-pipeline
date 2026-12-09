import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import {
  formatReport,
  formatTrace,
  hopTotals,
  type Report,
  reconcile,
  reconciliationAlerts,
  sendSlack,
  trace,
} from "@repo/reconciliation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDrill, drillPlan } from "../src/scenario/drill.ts";
import { parseDrillArgs } from "../src/scenario/drill-cli.ts";
import { FAULTS, SIMULATOR_SOURCE_ID, startWorld, type World } from "../src/scenario/world.ts";

/**
 * The simulated incident (PLAN Phase 13.6, docs/qa/incident/): a redirect starts dropping the ad's query
 * string → the daily reconciliation raises an alert → the evidence names the redirect → it is fixed → the
 * next reconciliation verifies it. Real local Postgres; HubSpot, Meta, Google and Slack are local fakes.
 */
const DAY = 86_400_000;
/** Days 0–2 healthy, 3–4 broken, 5–6 fixed. */
const BROKEN = [3, 4];
const DAYS = 7;
const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
const firstDay = new Date(today.getTime() - DAYS * DAY);
const dateOf = (day: number) => new Date(firstDay.getTime() + day * DAY).toISOString().slice(0, 10);

let prisma: PrismaClient;
let world: World;
let slack: Server;
const messages: string[] = [];
const daily: { report: Report; alerts: string[] }[] = [];
let options: Parameters<typeof reconcile>[1];

beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  slack = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    messages.push((JSON.parse(Buffer.concat(chunks).toString("utf8")) as { text: string }).text);
    res.writeHead(200).end("ok");
  });
  await new Promise<void>((resolve) => slack.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(slack.address() as AddressInfo).port}/fake-webhook`;
  world = await startWorld({
    prisma,
    connectionString: loadEnv(["databaseDirect"]).DIRECT_URL,
    seed: 13,
    firstDay,
  });
  for (let day = 0; day < DAYS; day++) {
    await world.runDay({ fault: BROKEN.includes(day) ? "redirect" : null, visitors: 30 });
    options = {
      from: dateOf(day),
      to: dateOf(day),
      now: world.clock.now,
      scope: world.scope,
      pgBossSchema: world.schema,
      showedStageIds: world.showedStageIds,
    };
    // The daily job, for the day that just ended.
    const report = await reconcile(prisma, options);
    const alerts = reconciliationAlerts(report);
    await sendSlack(url, alerts, `reconciliation ${report.from}`);
    daily.push({ report, alerts: alerts.map((a) => a.key) });
  }
}, 300_000);

afterAll(async () => {
  await world?.close();
  slack?.closeAllConnections();
  slack?.close();
  await prisma?.$disconnect();
});

const share = (report: Report, destination: string) => {
  const total = hopTotals(report).find(
    (t) => t.hop === "conversion_events" && t.destination === destination,
  );
  const missing = report.rows
    .filter((r) => r.destination === destination && r.reason === "no_click_id")
    .reduce((n, r) => n + r.count, 0);
  return { missing, total: total?.total ?? 0, share: missing / (total?.total || 1) };
};

/** SQL diagnostic 06, for this drill's sites. */
async function clickCapture() {
  const sql = readFileSync(
    path.resolve(import.meta.dirname, "../../../sql/diagnostics/06-click-capture-by-day.sql"),
    "utf8",
  );
  const rows =
    await prisma.$queryRawUnsafe<
      { day: Date; site: string; leads: bigint; with_click_id: bigint; without_session: bigint }[]
    >(sql);
  return rows
    .filter((r) => r.site === world.sites.saas.key)
    .sort((a, b) => a.day.getTime() - b.day.getTime())
    .map((r) => ({
      day: r.day.toISOString().slice(0, 10),
      leads: Number(r.leads),
      withClickId: Number(r.with_click_id),
    }));
}

describe("the incident: a redirect drops the click ID", () => {
  it("raises no click alert while the install is healthy", () => {
    for (const day of [0, 1, 2]) expect(daily[day]?.alerts, dateOf(day)).toEqual([]);
  });

  it("alerts on the first broken day's reconciliation", () => {
    for (const day of BROKEN) {
      expect(daily[day]?.alerts).toEqual(
        expect.arrayContaining(["gap:no_click_id:google", "gap:no_click_id:meta"]),
      );
      // Nearly every conversion lost its click. Refusing visitors' are counted as consent, not as the fault
      // (ADR 0005, R11), and the rest are still far above the alert's line.
      const report = daily[day]?.report as Report;
      const { missing, total, share: lost } = share(report, "google");
      const refused = report.rows
        .filter((r) => r.destination === "google" && r.reason === "click_ids_not_kept")
        .reduce((n, r) => n + r.count, 0);
      expect((missing + refused) / total).toBeGreaterThan(0.9);
      expect(lost).toBeGreaterThan(0.6);
    }
    expect(messages[0]).toContain("no_click_id");
    expect(messages).toHaveLength(BROKEN.length);
  });

  it("has the evidence that names the cause", async () => {
    const capture = await clickCapture();
    for (const day of BROKEN) {
      expect(capture.find((c) => c.day === dateOf(day))?.withClickId).toBe(0);
    }
    expect(capture.find((c) => c.day === dateOf(2))?.withClickId).toBeGreaterThan(0);
    // The server log: the ad URL arrives with its query, and the redirect answers without it.
    const dropped = world.accessLog.filter((l) => /GET \/go\?\S+ 307 location=\/lp$/.test(l));
    expect(dropped.length).toBeGreaterThan(0);
    for (const line of dropped) {
      expect(BROKEN.map(dateOf)).toContain(line.slice(0, 10));
    }
  });

  it("is verified fixed by the next reconciliations", () => {
    for (const day of [5, 6]) {
      const { report, alerts } = daily[day] as { report: Report; alerts: string[] };
      expect(alerts, dateOf(day)).toEqual([]);
      expect(share(report, "google").share).toBeLessThanOrEqual(0.4);
      expect(report.unexplainedGap).toBe(0);
    }
  });

  it("never leaves a record unexplained, broken or not", () => {
    expect(daily.map((d) => d.report.unexplainedGap)).toEqual(Array(DAYS).fill(0));
  });

  it("keeps the evidence when asked", async () => {
    const out = process.env.DRILL_OUT;
    if (!out) return;
    mkdirSync(out, { recursive: true });
    const write = (name: string, text: string) => writeFileSync(path.join(out, name), text);
    write(
      "daily.txt",
      `${daily
        .map(({ report, alerts }, day) => {
          const g = share(report, "google");
          const m = share(report, "meta");
          return `${report.from} ${BROKEN.includes(day) ? "broken " : "healthy"} unexplained=${report.unexplainedGap} no_click_id google ${g.missing}/${g.total} meta ${m.missing}/${m.total} alerts=[${alerts.join(", ")}]`;
        })
        .join("\n")}\n`,
    );
    write("slack-messages.txt", `${messages.join("\n\n---\n\n")}\n`);
    write("report-broken-day.md", formatReport(daily[3]?.report as Report));
    // The same two click dates again at the end, with the sales stages that have arrived since.
    const later = await reconcile(prisma, {
      ...options,
      from: dateOf(3),
      to: dateOf(4),
      write: false,
    });
    write("report-broken-days-at-the-end.md", formatReport(later));
    write("report-fixed-day.md", formatReport(daily[6]?.report as Report));
    write(
      "click-capture.txt",
      `${(await clickCapture()).map((c) => `${c.day} leads=${c.leads} with_click_id=${c.withClickId}`).join("\n")}\n`,
    );
    const sample = await trace(prisma, {
      ...options,
      from: dateOf(3),
      to: dateOf(4),
      sample: 10,
      simulatorSourceIds: new Map([[world.portalId.toString(), [SIMULATOR_SOURCE_ID]]]),
      readCrm: world.readCrm,
    });
    write("trace-broken-days.md", formatTrace(sample));
    const lines = world.accessLog.filter((l) => l.includes("GET /go?"));
    const example = (date: string) => lines.find((l) => l.startsWith(date)) ?? "";
    const count = (day: number) =>
      lines.filter((l) => l.startsWith(dateOf(day)) && l.endsWith("location=/lp")).length;
    write(
      "access-log-excerpt.txt",
      `healthy: ${example(dateOf(2))}\nbroken:  ${example(dateOf(3))}\nfixed:   ${example(dateOf(5))}\n\n${Array.from(
        { length: DAYS },
        (_, d) =>
          `${dateOf(d)} ad visits ${lines.filter((l) => l.startsWith(dateOf(d))).length}, redirected without the query ${count(d)}`,
      ).join("\n")}\n`,
    );
    write("simulated.json", `${JSON.stringify(world.injected)}\n`);
  });
});

describe("pnpm scenario random", () => {
  it("fixes the fault by seed, and different seeds reach every fault", () => {
    expect(drillPlan(7)).toEqual(drillPlan(7));
    const seen = new Set(Array.from({ length: 200 }, (_, s) => drillPlan(s).fault));
    expect(seen).toEqual(new Set(FAULTS));
    expect(parseDrillArgs(["random", "--seed", "3"])).toEqual({ command: "random", seed: 3 });
    expect(() => parseDrillArgs(["random"])).toThrow(/usage/);
  });

  it("refuses a database that isn't local", async () => {
    await expect(
      createDrill({
        prisma,
        connectionString: "postgresql://u:p@db.example.com:5432/x",
        databaseUrl: "postgresql://u:p@db.example.com:5432/x",
        seed: 1,
      }),
    ).rejects.toThrow(/localhost/);
  });
});
