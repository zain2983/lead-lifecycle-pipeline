import type { GoogleIngestRequest } from "./payload.ts";

const mask = (value: string) =>
  value.startsWith("synthetic-") ? "<redacted synthetic>" : "<redacted>";

/**
 * The request as it may be written to the ledger or an evidence file: account and conversion action IDs and
 * click IDs are masked (the ledger is append-only, so a privacy deletion couldn't remove them later).
 */
export function redactIngestRequest(request: GoogleIngestRequest) {
  return {
    ...request,
    destinations: request.destinations.map((destination) => ({
      operatingAccount: { ...destination.operatingAccount, accountId: "<redacted>" },
      loginAccount: { ...destination.loginAccount, accountId: "<redacted>" },
      productDestinationId: "<redacted>",
    })),
    events: request.events.map((event) => ({
      ...event,
      adIdentifiers: Object.fromEntries(
        Object.entries(event.adIdentifiers).map(([key, value]) => [key, mask(String(value))]),
      ),
    })),
  };
}

/** Remove the click and account IDs we sent from an answer, in case it echoes them. */
export function scrubGoogleResponse(response: unknown, request?: GoogleIngestRequest): unknown {
  if (response === null || response === undefined) return null;
  const sent = [
    ...(request?.events.flatMap((event) => Object.values(event.adIdentifiers)) ?? []),
    ...(request?.destinations.flatMap((d) => [
      d.operatingAccount.accountId,
      d.loginAccount.accountId,
      d.productDestinationId,
    ]) ?? []),
  ];
  let text = JSON.stringify(response);
  // A very short value would also match inside unrelated text; real IDs are far longer.
  for (const value of sent) {
    if (String(value).length >= 6) text = text.replaceAll(String(value), "<redacted>");
  }
  // A status answer echoes the destination, whose IDs the caller may not have at hand.
  text = text.replaceAll(/"(accountId|productDestinationId)":"[^"]*"/g, '"$1":"<redacted>"');
  return JSON.parse(text);
}
