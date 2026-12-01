import type { TikTokRequestBody } from "./client.ts";

const REDACTED = "<redacted>";
const mask = (value: string) => (value.includes("synthetic-") ? "<redacted synthetic>" : REDACTED);

/**
 * The request as it may be written to the ledger or an evidence file: every user value is masked (a hash is
 * still personal data, and the ledger is append-only), and so are the pixel and test event codes.
 */
export function redactTikTokRequest(request: TikTokRequestBody) {
  return {
    event_source: request.event_source,
    event_source_id: REDACTED,
    test_event_code: REDACTED,
    data: request.data.map((event) => ({
      ...event,
      user: Object.fromEntries(
        Object.entries(event.user).map(([key, value]) => [
          key,
          Array.isArray(value) ? value.map(mask) : mask(String(value)),
        ]),
      ),
    })),
  };
}

/** Remove anything we sent about a person, and our own codes, from an answer that echoes them. */
export function scrubTikTokResponse(response: unknown, request: TikTokRequestBody): unknown {
  if (response === null || response === undefined) return null;
  const sent = [
    request.event_source_id,
    request.test_event_code,
    ...request.data.flatMap((event) => Object.values(event.user).flat()),
  ];
  let text = JSON.stringify(response);
  // A very short value would also match inside unrelated text.
  for (const value of sent) {
    if (String(value).length >= 6) {
      text = text.replaceAll(JSON.stringify(String(value)).slice(1, -1), REDACTED);
    }
  }
  return JSON.parse(text);
}
