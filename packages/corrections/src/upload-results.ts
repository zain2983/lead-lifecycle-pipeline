import { redactText } from "@repo/core";
import type { Prisma, PrismaClient } from "@repo/db";
import { type Batch, itemRecord, loadBatch } from "./review.ts";

/**
 * What Google did with each row of an uploaded retraction file, as a person brings it back.
 *
 * Source (read 2026-12-01): https://support.google.com/google-ads/answer/7014069 — a file downloaded from the
 * Uploads page is a copy of the uploaded one with a `Results` column that confirms a row was imported or says
 * why it failed. https://support.google.com/google-ads/answer/7686280 says adjustments are uploaded the same
 * way.
 *
 * UNVERIFIED, all of it for adjustments: neither page shows an adjustment result file, names its columns
 * beyond `Results`, or gives the success wording. So nothing here guesses what counts as success: the person
 * copies it from their file. The same adjustment page says some ignored adjustments (an already retracted
 * conversion) report no error, so `applied` means "Google's file said so", not that the account changed.
 */
export const UPLOAD_RESULTS_VERSION = "gads-upload-results-1";
export const RESULT_COLUMN = "Results";
const ORDER_COLUMN = "Order ID";
const NAME_COLUMN = "Conversion Name";

export interface ResultRow {
  orderId: string;
  conversionName: string;
  /** Google's words, trimmed and redacted. Empty: the row has none. */
  result: string;
}

/** Cells of comma- or tab-separated text, with quoted cells. */
function cells(text: string, separator: string): string[][] {
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i] as string;
      else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === separator) {
      rows.at(-1)?.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      rows.at(-1)?.push(cell);
      cell = "";
      rows.push([]);
    } else cell += c;
  }
  if (quoted) throw new Error("the result file has an unclosed quote");
  rows.at(-1)?.push(cell);
  return rows.filter((row) => row.some((value) => value.trim() !== ""));
}

/** The rows of a `.csv` or `.tsv` result file. Lines above the header are skipped; Excel isn't read. */
export function parseUploadResults(content: string): ResultRow[] {
  const text = content.replace(/^﻿/, "");
  const wanted = [ORDER_COLUMN, NAME_COLUMN, RESULT_COLUMN].map((name) => name.toLowerCase());
  for (const separator of [",", "\t"]) {
    const rows = cells(text, separator);
    const header = rows.findIndex((row) => {
      const names = row.map((value) => value.trim().toLowerCase());
      return wanted.every((name) => names.includes(name));
    });
    if (header < 0) continue;
    const names = (rows[header] as string[]).map((value) => value.trim().toLowerCase());
    const [order, name, result] = wanted.map((column) => names.indexOf(column)) as number[];
    const value = (row: string[], at: number | undefined) => (row[at as number] ?? "").trim();
    return rows.slice(header + 1).map((row) => ({
      orderId: value(row, order),
      conversionName: value(row, name),
      result: redactText(value(row, result)),
    }));
  }
  // Google puts a file-level error in the first row, so show it.
  const [first = ""] = text.split(/\r?\n/);
  throw new Error(
    `no header with "${ORDER_COLUMN}", "${NAME_COLUMN}" and "${RESULT_COLUMN}"; the first line is: ${redactText(first).slice(0, 200)}`,
  );
}

export type UploadOutcome = "applied" | "rejected";

export interface UploadedItem {
  conversionEventId: string;
  status: string;
  /** What was recorded about it, or why the status stayed as it was. */
  why: string;
}

export interface UploadResults {
  items: UploadedItem[];
  /** Rows of the batch's file that the result said nothing about. */
  unanswered: number;
}

/** Statuses an upload's answer may set or correct. The others describe rows that couldn't adjust anything. */
const ANSWERABLE = ["submitted", "applied", "rejected"];

async function uploadedBatch(prisma: PrismaClient, batchId: string): Promise<Batch> {
  const batch = await loadBatch(prisma, batchId);
  if (!batch) throw new Error("no such batch");
  if (batch.path !== "ui_file" || !batch.submittedAt) {
    throw new Error("only an upload batch whose upload is recorded");
  }
  return batch;
}

function write(
  prisma: PrismaClient,
  item: Batch["items"][number],
  upload: Record<string, unknown>,
  status: UploadOutcome | null,
) {
  const next = status && ANSWERABLE.includes(item.status) ? status : item.status;
  const record = { ...itemRecord(item.result), upload };
  return {
    next,
    update: prisma.correctionItem.update({
      where: { id: item.id },
      data: { status: next, result: record as unknown as Prisma.InputJsonValue },
    }),
  };
}

/**
 * Record Google's result file on the batch's items. A row whose text equals `successText` is `applied`; any
 * other text is `rejected`, as the help page says the column otherwise explains the failure. Without
 * `successText`, and for a row with no text, the words are kept and the status stays. A file naming a row that
 * isn't in this batch changes nothing.
 */
export async function recordUploadResults(
  prisma: PrismaClient,
  batchId: string,
  input: { content: string; fileSha256: string; successText?: string; now?: Date },
): Promise<UploadResults> {
  const batch = await uploadedBatch(prisma, batchId);
  const rows = parseUploadResults(input.content);
  const inFile = new Map(
    batch.items.flatMap((item) => {
      const { row } = itemRecord(item.result);
      return row ? [[row.orderId, { item, row }] as const] : [];
    }),
  );
  const seen = new Set<string>();
  const matched = rows.map((answer) => {
    const found = inFile.get(answer.orderId);
    if (!found || found.row.conversionName !== answer.conversionName) {
      throw new Error(`the result file has a row that isn't in this batch: ${answer.orderId}`);
    }
    if (seen.has(answer.orderId)) throw new Error(`two rows for order ID ${answer.orderId}`);
    seen.add(answer.orderId);
    return { ...found, answer };
  });
  if (matched.length === 0) throw new Error("the result file has no rows");
  const success = input.successText?.trim();
  const recordedAt = (input.now ?? new Date()).toISOString();
  const writes = matched.map(({ item, answer }) => {
    const status: UploadOutcome | null =
      !success || !answer.result ? null : answer.result === success ? "applied" : "rejected";
    const { next, update } = write(
      prisma,
      item,
      {
        source: "result_file",
        version: UPLOAD_RESULTS_VERSION,
        resultText: answer.result,
        ...(success ? { successText: success } : {}),
        fileSha256: input.fileSha256,
        recordedAt,
      },
      status,
    );
    return {
      update,
      item: {
        conversionEventId: item.conversionEventId,
        status: next,
        why: answer.result || "no result text",
      },
    };
  });
  await prisma.$transaction(writes.map((w) => w.update));
  return { items: writes.map((w) => w.item), unanswered: inFile.size - seen.size };
}

/** One row's outcome as a person read it in Google Ads, with what they saw. */
export async function recordUploadStatus(
  prisma: PrismaClient,
  batchId: string,
  input: { conversionEventId: string; status: UploadOutcome; note: string; now?: Date },
): Promise<UploadedItem> {
  const batch = await uploadedBatch(prisma, batchId);
  const item = batch.items.find((i) => i.conversionEventId === input.conversionEventId);
  if (!item || !itemRecord(item.result).row || !ANSWERABLE.includes(item.status)) {
    throw new Error("only a submitted row of this batch's file");
  }
  const note = redactText(input.note.trim());
  const { next, update } = write(
    prisma,
    item,
    { source: "person", resultText: note, recordedAt: (input.now ?? new Date()).toISOString() },
    input.status,
  );
  await update;
  return { conversionEventId: item.conversionEventId, status: next, why: note };
}
