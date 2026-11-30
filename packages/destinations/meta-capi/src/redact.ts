import type { MetaRequestBody } from "./client.ts";

const REDACTED = "<redacted>";

/** A value that may stay readable: it is labelled synthetic, so only the label is kept. */
const mask = (value: string) => (value.includes("synthetic-") ? "<redacted synthetic>" : REDACTED);

/**
 * The request as it may be written to the ledger or an evidence file. Every user identifier is masked (a
 * hash is still personal data, and the ledger is append-only, so a privacy deletion couldn't remove it
 * later), the test event code is masked, and a page URL loses its query.
 */
export function redactMetaRequest(request: MetaRequestBody) {
  return {
    test_event_code: REDACTED,
    data: request.data.map((event) => ({
      ...event,
      ...(event.event_source_url
        ? { event_source_url: event.event_source_url.split(/[?#]/)[0] }
        : {}),
      user_data: Object.fromEntries(
        Object.entries(event.user_data).map(([key, value]) => [
          key,
          Array.isArray(value) ? value.map(mask) : mask(String(value)),
        ]),
      ),
    })),
  };
}

/** Remove anything we sent about a person from a platform's answer, in case it is echoed back. */
export function scrubMetaResponse(response: unknown, request: MetaRequestBody): unknown {
  if (response === null || response === undefined) return null;
  const sent = request.data.flatMap((event) => [
    ...Object.values(event.user_data).flat(),
    ...(event.event_source_url ? [event.event_source_url] : []),
  ]);
  let text = JSON.stringify(response);
  for (const value of sent) {
    text = text.replaceAll(JSON.stringify(String(value)).slice(1, -1), REDACTED);
  }
  return JSON.parse(text);
}
