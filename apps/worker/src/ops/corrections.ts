import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadEnv, redactText } from "@repo/core";
import {
  batchFingerprint,
  checkRestatements,
  decideBatch,
  exportBatch,
  fileSha256,
  listBatches,
  type ManualDisposition,
  type MicrosoftAdjustDeps,
  type PrepareResult,
  parseUploadResults,
  parseUtcOffset,
  prepareCorrections,
  type RestateDeps,
  recordUpload,
  recordUploadResults,
  recordUploadStatus,
  submitMicrosoftAdjustments,
  submitRestatements,
  type UploadOutcome,
} from "@repo/corrections";
import { HubSpotTokenManager, parseEncryptionKey, prismaOAuthTokenStore } from "@repo/crm-hubspot";
import type { PrismaClient } from "@repo/db";
import { googleFromEnv, microsoftFromEnv } from "@repo/delivery";
import { withOpsDb } from "./db.ts";

export const CORRECTIONS_USAGE = `usage: pnpm ops corrections <command>

  prepare [--portal <id>] [--time-zone +0000] [--out <dir>]
          [--lead <id> --disposition <d> --evidence <text> --confirmed-by <name>
           [--event <conversion event id> --total <new total>]]
                 turn confirmed dispositions into correction batches that wait for approval, and write the
                 retraction file (default folder corrections-out/). Without --lead it reads approved spam
                 and duplicate proposals and CRM labels. Sends nothing. Safe to run again.
  list           the batches, their items and the fingerprint an approval must name.
  approve --batch <id> --by <name> --fingerprint <hex> [--reject]
                 the same decision as the console's Corrections page.
  export --batch <id>      write an approved batch's upload file again and check it is unchanged.
  uploaded --batch <id>    record that a person uploaded the file in the Google Ads UI. Run it again with
                 Google's answer, either:
                 --results <file.csv|tsv> [--success-text <text>]  the downloaded result file. Rows whose
                 Results text equals --success-text become applied, other text rejected; without it the text
                 is kept and the status stays. The format is UNVERIFIED (ADR 0011).
                 --event <conversion event id> --status applied|rejected --note <what Google showed>
  submit --batch <id>      send an approved restatement batch through Data Manager, or an approved Microsoft
                 batch (retractions and restatements) through its API.
  check --batch <id>       ask Google what became of submitted restatements.`;

export type CorrectionsArgs =
  | {
      command: "prepare";
      portalId?: bigint;
      utcOffset: string;
      outDir: string;
      manual?: ManualDisposition;
    }
  | { command: "list" }
  | {
      command: "approve";
      batchId: string;
      approver: string;
      fingerprint: string;
      approved: boolean;
    }
  | { command: "export" | "submit" | "check"; batchId: string }
  | {
      command: "uploaded";
      batchId: string;
      results?: { file: string; successText?: string };
      row?: { conversionEventId: string; status: UploadOutcome; note: string };
    };

const DEFAULT_OUT = resolve(import.meta.dirname, "../../../../corrections-out");
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function parseCorrectionsArgs(argv: readonly string[]): CorrectionsArgs {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      portal: { type: "string" },
      "time-zone": { type: "string" },
      out: { type: "string" },
      lead: { type: "string" },
      disposition: { type: "string" },
      evidence: { type: "string" },
      "confirmed-by": { type: "string" },
      event: { type: "string" },
      total: { type: "string" },
      batch: { type: "string" },
      by: { type: "string" },
      fingerprint: { type: "string" },
      reject: { type: "boolean" },
      results: { type: "string" },
      "success-text": { type: "string" },
      status: { type: "string" },
      note: { type: "string" },
    },
  });
  const fail = (problem: string) => new Error(`${problem}\n\n${CORRECTIONS_USAGE}`);
  const [command, ...extra] = positionals;
  if (extra.length > 0) throw fail(`unexpected argument ${extra[0]}`);
  const id = (name: "batch" | "lead" | "event") => {
    const value = values[name];
    if (!value || !UUID.test(value)) throw fail(`--${name} must be an ID`);
    return value;
  };
  if (command === "list") return { command };
  if (command === "prepare") {
    const utcOffset = values["time-zone"] ?? "+0000";
    parseUtcOffset(utcOffset);
    if (values.portal !== undefined && !/^[1-9]\d*$/.test(values.portal)) {
      throw fail("--portal must be a portal ID");
    }
    let manual: ManualDisposition | undefined;
    if (values.lead !== undefined) {
      const { disposition, evidence, total } = values;
      const confirmedBy = values["confirmed-by"];
      if (!disposition || !evidence || !confirmedBy) {
        throw fail("--lead needs --disposition, --evidence and --confirmed-by");
      }
      if (total !== undefined && !/^\d+(\.\d{1,2})?$/.test(total)) {
        throw fail("--total must be an amount like 120 or 120.50");
      }
      manual = {
        leadId: id("lead"),
        disposition,
        evidence,
        confirmedBy,
        ...(values.event !== undefined ? { conversionEventId: id("event") } : {}),
        ...(total !== undefined ? { restatedTotal: Number(total) } : {}),
      };
    }
    return {
      command,
      utcOffset,
      outDir: values.out ? resolve(values.out) : DEFAULT_OUT,
      ...(values.portal ? { portalId: BigInt(values.portal) } : {}),
      ...(manual ? { manual } : {}),
    };
  }
  if (command === "approve") {
    if (!values.by?.trim()) throw fail("--by is required: who decides");
    if (!values.fingerprint) throw fail("--fingerprint is required: see corrections list");
    return {
      command,
      batchId: id("batch"),
      approver: values.by.trim(),
      fingerprint: values.fingerprint,
      approved: !values.reject,
    };
  }
  if (command === "uploaded") {
    const batchId = id("batch");
    const { results, status, note, event } = values;
    const successText = values["success-text"];
    const oneRow = event !== undefined || status !== undefined || note !== undefined;
    if (results !== undefined && oneRow) throw fail("--results or one row, not both");
    if (successText !== undefined && results === undefined) {
      throw fail("--success-text goes with --results");
    }
    if (results !== undefined) {
      const file = resolve(results);
      return { command, batchId, results: { file, ...(successText ? { successText } : {}) } };
    }
    if (!oneRow) return { command, batchId };
    if (status !== "applied" && status !== "rejected") {
      throw fail("--status must be applied or rejected");
    }
    if (!note?.trim()) throw fail("--note is required: what Google showed");
    return { command, batchId, row: { conversionEventId: id("event"), status, note } };
  }
  if (command === "export" || command === "submit" || command === "check") {
    return { command, batchId: id("batch") };
  }
  throw fail(`unknown corrections command ${command ?? "(none)"}`);
}

export function formatPrepared(result: PrepareResult): string {
  const lines = [`rules ${result.ruleVersion}`];
  for (const d of result.decisions) {
    lines.push(`lead ${d.leadId}: ${d.disposition} -> ${d.action} (${d.reason})`);
  }
  for (const batch of result.batches) {
    lines.push(
      `batch ${batch.id}  ${batch.destination}  ${batch.path}  ${batch.filePath ?? "no file"}`,
    );
    for (const item of batch.items) {
      lines.push(
        `  ${item.conversionEventId}  ${item.status}${item.inFile ? "  in file" : ""}  ${item.why}`,
      );
    }
  }
  for (const w of result.waiting) {
    lines.push(
      `waiting ${w.conversionEventId}: ${w.why}${w.until ? ` (until ${w.until.toISOString()})` : ""}`,
    );
  }
  for (const s of result.skipped) {
    lines.push(`skipped ${s.conversionEventId ?? s.leadId}: ${s.why}`);
  }
  if (result.batches.length === 0) lines.push("no new batch");
  return lines.join("\n");
}

/** A HubSpot client per portal, for reading the click ID again at send time. */
function hubspotClients(prisma: PrismaClient): RestateDeps["clientFor"] {
  const env = loadEnv(["hubspotTokenRefresh", "hubspotApi"]);
  const tokens = new HubSpotTokenManager({
    clientId: env.HUBSPOT_CLIENT_ID,
    clientSecret: env.HUBSPOT_CLIENT_SECRET,
    tokenUrl: env.HUBSPOT_OAUTH_TOKEN_URL,
    encryptionKey: parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY),
    rateLimit: env.HUBSPOT_RATE_LIMIT,
    store: prismaOAuthTokenStore(prisma),
  });
  return (portalId) => tokens.clientFor(portalId, { baseUrl: env.HUBSPOT_API_BASE_URL });
}

function restateDeps(prisma: PrismaClient): RestateDeps {
  const google = googleFromEnv(loadEnv(["googleDataManager"]));
  if (!google) throw new Error("Google Data Manager credentials are not set: nothing was sent");
  return { prisma, google, clientFor: hubspotClients(prisma) };
}

function microsoftDeps(prisma: PrismaClient): MicrosoftAdjustDeps {
  const microsoft = microsoftFromEnv(loadEnv(["microsoftAds"]));
  if (!microsoft)
    throw new Error("Microsoft Advertising credentials are not set: nothing was sent");
  return { prisma, microsoft, clientFor: hubspotClients(prisma) };
}

/** Record the upload (the first time) and whatever Google's answer was brought with it. */
export async function uploaded(
  prisma: PrismaClient,
  args: Extract<CorrectionsArgs, { command: "uploaded" }>,
): Promise<string[]> {
  const { batchId, results, row } = args;
  // Read and parse before anything is written, so a bad file records nothing.
  const content = results ? await readFile(results.file, "utf8") : undefined;
  if (content !== undefined) parseUploadResults(content);
  const lines: string[] = [];
  const batch = await prisma.correctionBatch.findUnique({ where: { id: batchId } });
  if (!batch?.submittedAt || (!results && !row)) {
    lines.push(JSON.stringify(await recordUpload(prisma, batchId)));
  }
  if (results && content !== undefined) {
    const answer = await recordUploadResults(prisma, batchId, {
      content,
      fileSha256: fileSha256(content),
      successText: results.successText,
    });
    for (const item of answer.items) {
      lines.push(redactText(`${item.conversionEventId}  ${item.status}  ${item.why}`));
    }
    if (answer.unanswered > 0) lines.push(`${answer.unanswered} rows of the file have no result`);
    if (!results.successText) {
      lines.push("no --success-text: the words were kept and no status changed");
    }
  }
  if (row) {
    const item = await recordUploadStatus(prisma, batchId, row);
    lines.push(`${item.conversionEventId}  ${item.status}  ${item.why}`);
  }
  return lines;
}

export async function runCorrections(args: CorrectionsArgs): Promise<boolean> {
  return withOpsDb(async (_boss, prisma) => {
    switch (args.command) {
      case "prepare": {
        const { command: _, ...options } = args;
        console.log(formatPrepared(await prepareCorrections(prisma, options)));
        return;
      }
      case "list":
        for (const batch of await listBatches(prisma)) {
          console.log(
            `batch ${batch.id}  ${batch.destination}  ${batch.path}  ${batch.decision ?? "undecided"}  fingerprint ${batchFingerprint(batch)}`,
          );
          for (const item of batch.items) {
            console.log(
              `  ${item.conversionEventId}  ${item.kind}  ${item.reason}  ${item.status}`,
            );
          }
        }
        return;
      case "approve": {
        const outcome = await decideBatch(prisma, args.batchId, args);
        if (outcome !== "decided") throw new Error(`nothing changed: ${outcome}`);
        console.log(args.approved ? "approved" : "rejected");
        return;
      }
      case "export":
        console.log(JSON.stringify(await exportBatch(prisma, args.batchId)));
        return;
      case "uploaded":
        for (const line of await uploaded(prisma, args)) console.log(line);
        return;
      case "submit":
      case "check": {
        const batch = await prisma.correctionBatch.findUnique({ where: { id: args.batchId } });
        const microsoft = batch?.path === "microsoft_api";
        if (microsoft && args.command === "check") {
          throw new Error("Microsoft answers at once: there is no status to ask for");
        }
        const items = microsoft
          ? await submitMicrosoftAdjustments(microsoftDeps(prisma), args.batchId)
          : await (args.command === "submit" ? submitRestatements : checkRestatements)(
              restateDeps(prisma),
              args.batchId,
            );
        for (const item of items) {
          console.log(redactText(`${item.itemId}  ${item.status}  ${item.why ?? ""}`));
        }
      }
    }
  });
}
