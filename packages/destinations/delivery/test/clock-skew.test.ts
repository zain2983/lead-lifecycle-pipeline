import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RetryableDeliveryError } from "../src/deliver.ts";
import { relativeStartAfter } from "../src/jobs.ts";
import { CLAIM_EXPIRES_MS, createLedger } from "../src/ledger.ts";
import { startWorld, type World } from "./helpers.ts";

/** QA pass 2, round 2: what a claim's age means must not depend on which machine's clock asks. */
let world: World;
beforeEach(async () => {
  world = await startWorld();
});
afterEach(() => world.close());

const sql = async () => {
  const contact = world.seededContact((lead) => lead.vertical === "b2b_saas");
  return world.change({ objectId: contact.id });
};
const meta = (status: number, code: number) => ({ status, body: { error: { code } } });

describe("a sending claim is aged by the database's clock", () => {
  /** A row as a worker leaves it while it sends: pending, `sending`, an earlier answered send, claimed `ageSeconds` ago. */
  async function claimed(ageSeconds: number) {
    const job = await sql();
    const done = await world.run("meta", job);
    const row = {
      conversionEventId: done.conversionEventId as string,
      destination: "meta" as const,
    };
    await world.prisma.$executeRaw`
      UPDATE delivery_status SET state = 'pending', reason = 'sending',
             updated_at = clock_timestamp() - make_interval(secs => ${ageSeconds})
       WHERE conversion_event_id = ${row.conversionEventId}::uuid`;
    return row;
  }

  it("is still busy when the asking machine's clock runs far ahead", async () => {
    const row = await claimed(5);
    const ledger = createLedger(world.prisma);
    const ahead = new Date(Date.now() + 10 * 60_000);
    expect((await ledger.standing(row, ahead)).kind).toBe("busy");
  });

  it("is expired once it is older than the limit, whatever the asking machine's clock says", async () => {
    const row = await claimed(CLAIM_EXPIRES_MS / 1000 + 5);
    const ledger = createLedger(world.prisma);
    const behind = new Date(Date.now() - 10 * 60_000);
    expect((await ledger.standing(row, behind)).kind).toBe("open");
  });
});

describe("a late retry is never left without a job", () => {
  it("fails the job when the follow-up can't be queued, so the queue retries it", async () => {
    // retry_later: the platform says to come back in hours; the ledger row is written, then the retry queued.
    world.meta.failNext(meta(400, 368));
    const job = await sql();
    await expect(
      world.run("meta", job, {
        schedule: async () => {
          throw new Error("queue unreachable");
        },
      }),
    ).rejects.toThrow("queue unreachable");
    // The job did not complete (a crash at the same point leaves it active, and it expires): the queue
    // runs it again, and it sends the same event ID. Nothing is left `pending` with no job to move it.
    const again = await world.run("meta", job);
    expect(again).toMatchObject({ state: "accepted" });
    expect(world.meta.requests.map((r) => r.data[0]?.event_id)).toHaveLength(2);
    expect(new Set(world.meta.requests.map((r) => r.data[0]?.event_id)).size).toBe(1);
    void RetryableDeliveryError;
  });
});

describe("a follow-up is queued relative to the database's clock", () => {
  it("turns a worker-clock time into seconds from now, never negative", () => {
    const now = new Date("2026-11-30T12:00:00Z");
    expect(relativeStartAfter(new Date("2026-11-30T18:00:00Z"), now)).toBe(6 * 3600);
    expect(relativeStartAfter(new Date("2026-11-30T11:00:00Z"), now)).toBe(0);
  });
});
