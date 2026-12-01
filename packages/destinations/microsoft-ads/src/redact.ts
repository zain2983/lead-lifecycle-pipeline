import { type MicrosoftRequest, rowsOf } from "./payload.ts";

const mask = (value: string) =>
  value.startsWith("synthetic-") ? "<redacted synthetic>" : "<redacted>";

/**
 * The request as it may be written to the ledger or an evidence file: the click ID is masked (the ledger is
 * append-only, so a privacy deletion couldn't remove it later). Account IDs and tokens are headers, which
 * are never part of it.
 */
export function redactMicrosoftRequest(request: MicrosoftRequest) {
  const key =
    "OfflineConversions" in request ? "OfflineConversions" : "OfflineConversionAdjustments";
  return {
    [key]: rowsOf(request).map((row) => ({
      ...row,
      MicrosoftClickId: mask(row.MicrosoftClickId),
    })),
  };
}

/** Remove the click ID we sent from an answer, in case it is echoed back. */
export function scrubMicrosoftResponse(response: unknown, request: MicrosoftRequest): unknown {
  if (response === null || response === undefined) return null;
  let text = JSON.stringify(response);
  for (const row of rowsOf(request)) {
    text = text.replaceAll(JSON.stringify(row.MicrosoftClickId).slice(1, -1), "<redacted>");
  }
  return JSON.parse(text);
}
