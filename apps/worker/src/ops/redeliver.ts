import { parseArgs } from "node:util";
import {
  AD_DESTINATIONS,
  type AdDestinationName,
  ERROR_CLASSES,
  type ErrorClass,
  redactText,
} from "@repo/core";
import { type RedeliverItem, type RedeliverOptions, redeliver } from "@repo/delivery";
import { ensureQueues } from "@repo/queue";
import { withOpsDb } from "./db.ts";
import { parseSince } from "./replay.ts";

export const REDELIVER_USAGE = `usage: pnpm ops redeliver --destination google|meta|microsoft|tiktok --since <time> [--class <error class>]
                          [--event <conversion event id>] [--include-unknown] [--apply]

  redeliver      send rejected rows again after their cause was fixed, under the same event ID. --since
                 selects by when the row last changed. --include-unknown also reopens unanswered rows that
                 no platform request is waiting on (a repeat of the same ID adjusts or deduplicates).
                 Routing runs again at send time. Dry run unless --apply. (A job that ran out of retries
                 is in a dead-letter queue instead: pnpm ops replay.)`;

export type RedeliverArgs = Omit<RedeliverOptions, "now" | "transaction">;

export function parseRedeliverArgs(argv: readonly string[]): RedeliverArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      destination: { type: "string" },
      since: { type: "string" },
      class: { type: "string" },
      event: { type: "string" },
      "include-unknown": { type: "boolean" },
      apply: { type: "boolean" },
    },
    strict: true,
  });
  const fail = (problem: string) => new Error(`${problem}\n\n${REDELIVER_USAGE}`);
  if (!(AD_DESTINATIONS as readonly string[]).includes(values.destination ?? "")) {
    throw fail(`--destination must be one of ${AD_DESTINATIONS.join(", ")}`);
  }
  if (!values.since) throw fail("--since is required");
  if (values.class && !(ERROR_CLASSES as readonly string[]).includes(values.class)) {
    throw fail(`--class must be one of ${ERROR_CLASSES.join(", ")}`);
  }
  if (values.event && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(values.event)) {
    throw fail("--event must be a conversion event ID");
  }
  return {
    destination: values.destination as AdDestinationName,
    since: parseSince(values.since),
    states: values["include-unknown"] ? ["rejected", "unknown"] : ["rejected"],
    ...(values.class ? { errorClass: values.class as ErrorClass } : {}),
    ...(values.event ? { conversionEventId: values.event } : {}),
    apply: values.apply ?? false,
  };
}

export function formatRedeliverItem(item: RedeliverItem): string {
  return [
    `${item.action.replace("_", " ")}  ${item.destination}  event ${item.conversionEventId}`,
    `${item.state}  ${item.errorClass ?? "-"}  ${item.reason ?? ""}`,
    ...(item.why ? [item.why] : []),
  ].join("  ");
}

export async function runRedeliver(args: RedeliverArgs): Promise<boolean> {
  return withOpsDb(async (boss, prisma) => {
    if (args.apply) await ensureQueues(boss);
    const items = await redeliver(prisma, boss, {
      ...args,
      transaction: { timeout: 20_000, maxWait: 10_000 },
    });
    console.log(
      `redeliver ${args.destination} since ${args.since.toISOString()}${args.apply ? "" : " (dry run: nothing changes; --apply reopens)"}`,
    );
    for (const item of items) console.log(redactText(formatRedeliverItem(item)));
    console.log(`${items.filter((item) => item.action !== "skip").length} of ${items.length} rows`);
  });
}
