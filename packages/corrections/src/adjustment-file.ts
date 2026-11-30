import { createHash } from "node:crypto";

/**
 * Google's conversion-adjustment upload file, for retractions (the Data Manager API has none: ADR 0004).
 * A person uploads it in the Google Ads UI.
 *
 * Source (read 2026-11-30): https://support.google.com/google-ads/answer/7686280 — the columns Order ID,
 * Conversion Name, Adjustment Time, Adjustment Type, Adjusted Value, Adjusted Value Currency; `RETRACT`
 * needs no value; `yyyy-MM-dd HH:mm:ss+z` with a +hhmm offset; the adjustment time is after the conversion
 * and before the upload; no extra columns and no personal data; adjustments within 54 days, best at least
 * 24 hours after the conversion. Rows are keyed by order ID, which Google recommends and which is the
 * `transactionId` we ingested.
 *
 * UNVERIFIED: the template itself downloads only from inside a Google Ads account, so the header row's
 * exact spelling, its column order and whether it wants a `Parameters:TimeZone=` line are taken from the
 * help page's field list, not from the file. Each time here carries its own offset, so no such line is
 * written. Compare with the downloaded template before the first upload.
 */
export const ADJUSTMENT_TEMPLATE_VERSION = "gads-adjustments-1";

export const ADJUSTMENT_COLUMNS = [
  "Order ID",
  "Conversion Name",
  "Adjustment Time",
  "Adjustment Type",
  "Adjusted Value",
  "Adjusted Value Currency",
] as const;

export const MIN_ADJUSTMENT_AGE_MS = 24 * 60 * 60_000;
export const ADJUSTMENT_WINDOW_MS = 54 * 24 * 60 * 60_000;

export interface RetractionRow {
  /** Our event ID: the order ID Google recorded. */
  orderId: string;
  conversionName: string;
  /** `yyyy-MM-dd HH:mm:ss+hhmm`. */
  adjustmentTime: string;
}

/** `+0000`, `-0500`, `+0530`. */
export function parseUtcOffset(offset: string): number {
  const match = /^([+-])(0\d|1[0-4])([0-5]\d)$/.exec(offset);
  if (!match) throw new Error(`time zone offset must look like +0000 or -0500: ${offset}`);
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return (match[1] === "-" ? -1 : 1) * minutes;
}

/** One instant as Google's `yyyy-MM-dd HH:mm:ss+z`, in the given offset. The zone is always written. */
export function formatAdjustmentTime(instant: Date, utcOffset: string): string {
  const local = new Date(instant.getTime() + parseUtcOffset(utcOffset) * 60_000);
  return `${local.toISOString().slice(0, 19).replace("T", " ")}${utcOffset}`;
}

function field(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** The file's text. The same rows give the same bytes, whatever order they come in. */
export function renderRetractionFile(rows: readonly RetractionRow[]): string {
  const lines = [...rows]
    .sort((a, b) => (a.orderId < b.orderId ? -1 : 1))
    .map((row) =>
      [row.orderId, row.conversionName, row.adjustmentTime, "RETRACT", "", ""].map(field).join(","),
    );
  return [ADJUSTMENT_COLUMNS.join(","), ...lines, ""].join("\n");
}

export const fileSha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** The versions, the batch and the content are all in the name. */
export function adjustmentFileName(ruleVersion: string, batchId: string, content: string): string {
  return `google-retractions_${ruleVersion}_${batchId.slice(0, 8)}_${fileSha256(content).slice(0, 12)}.csv`;
}
