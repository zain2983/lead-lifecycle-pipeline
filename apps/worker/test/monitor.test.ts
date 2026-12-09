import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { Sentry, startObservability } from "../src/observability.ts";
import {
  type CheckInEvent,
  cronMonitors,
  cronRunner,
  type MonitorConfig,
  unmonitored,
} from "../src/ops/monitor.ts";
import { dispatch } from "../src/ops/phase13.ts";

function recorder() {
  const calls: { event: CheckInEvent; config: MonitorConfig }[] = [];
  const checkIn = (event: CheckInEvent, config: MonitorConfig) => {
    calls.push({ event, config });
    return "check-in-1";
  };
  return { calls, runner: cronRunner(checkIn) };
}

describe("cron monitors", () => {
  const repoFile = (path: string) =>
    readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

  it("match the schedules in the workflows", () => {
    const monitors = cronMonitors(undefined);
    expect(monitors.reconcile?.schedule.value).toBe("17 6 * * *");
    expect(monitors.retention?.schedule.value).toBe("17 6 * * *");
    for (const config of Object.values(monitors)) expect(config.timezone).toBe("UTC");
  });

  // GitHub's own schedule left gaps of up to 21.5 hours: only about a day without a sweep is a fault.
  it.each([undefined, "", "off"])("alerts after about a day without a sweep (%j)", (value) => {
    expect(cronMonitors(value).sweep).toMatchObject({
      schedule: { type: "crontab", value: "0 * * * *" },
      checkinMargin: 1440,
      maxRuntime: 10,
    });
  });

  it("expects a sweep every 10 minutes when SWEEP_DISPATCH=pg_cron, on the database job's schedule", () => {
    const sweep = cronMonitors("pg_cron").sweep;
    expect(sweep).toMatchObject({
      schedule: { type: "crontab", value: "2-59/10 * * * *" },
      checkinMargin: 15,
      maxRuntime: 10,
    });
    expect(
      repoFile("packages/db/prisma/migrations/20261209000000_sweep_dispatch/migration.sql"),
    ).toContain(`'${sweep?.schedule.value}'`);
  });

  it("is told by sweeper.yml which one to declare", () => {
    expect(repoFile(".github/workflows/sweeper.yml")).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, not ours.
      "SWEEP_DISPATCH: ${{ vars.SWEEP_DISPATCH }}",
    );
  });

  it("checks in as started, then ok, with the same ID, when the command exits 0", async () => {
    const { calls, runner } = recorder();
    expect(await runner("reconcile", async () => 0)).toBe(0);
    expect(calls.map((c) => [c.event.monitorSlug, c.event.status])).toEqual([
      ["ops-reconcile", "in_progress"],
      ["ops-reconcile", "ok"],
    ]);
    expect(calls[1]?.event).toMatchObject({ checkInId: "check-in-1" });
    expect(calls[0]?.config).toEqual(cronMonitors(undefined).reconcile);
  });

  it("sends the schedule it was given with the check-in", async () => {
    const calls: MonitorConfig[] = [];
    const runner = cronRunner((_event, config) => {
      calls.push(config);
      return "id";
    }, cronMonitors("pg_cron"));
    await runner("sweep", async () => 0);
    expect(calls[0]?.schedule.value).toBe("2-59/10 * * * *");
  });

  it("checks in as error when the command exits non-zero, and returns its code", async () => {
    const { calls, runner } = recorder();
    expect(await runner("sweep", async () => 1)).toBe(1);
    expect(calls.at(-1)?.event.status).toBe("error");
  });

  it("checks in as error when the command throws, and rethrows", async () => {
    const { calls, runner } = recorder();
    await expect(
      runner("retention", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(calls.at(-1)?.event.status).toBe("error");
  });

  it("leaves a command with no monitor alone", async () => {
    const { calls, runner } = recorder();
    expect(await runner("queues", async () => 0)).toBe(0);
    expect(await runner("", async () => 2)).toBe(2);
    expect(calls).toEqual([]);
  });

  it("is wrapped around the real commands by dispatch, and not around an argument error", async () => {
    const { calls, runner } = recorder();
    // A bad option fails parsing (exit 2) before anything touches the database.
    expect(await dispatch(["retention", "--nonsense"], runner)).toBe(2);
    expect(calls.map((c) => c.event.status)).toEqual(["in_progress", "error"]);
    expect(await dispatch(["heartbeat", "--nonsense"], runner)).toBe(2);
    expect(calls).toHaveLength(2);
  });

  it("does nothing when unmonitored", async () => {
    expect(await unmonitored("sweep", async () => 3)).toBe(3);
  });
});

describe("Sentry without a DSN", () => {
  afterEach(() => Sentry.getClient()?.close());

  it("stays off: no client, no tracer, and shutdown works", async () => {
    const observability = startObservability("test", {});
    expect(observability.settings).toBeUndefined();
    expect(observability.telemetry.enabled).toBe(false);
    expect(Sentry.getClient()).toBeUndefined();
    Sentry.captureException(new Error("nobody hears this"));
    await observability.shutdown();
  });
});
