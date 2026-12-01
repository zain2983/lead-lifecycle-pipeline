import type { KeyObject } from "node:crypto";
import { errorText, logLine } from "@repo/core";
import {
  checkFreshness,
  type GoHighLevelWebhook,
  parseWebhook,
  SIGNATURE_HEADER,
  verifySignature,
} from "@repo/crm-gohighlevel";

/** Far above the documented payloads; a longer body is refused unread. */
export const MAX_BODY_BYTES = 256 * 1024;

export interface GoHighLevelWebhookConfig {
  publicKey: KeyObject;
  locationIds: readonly string[];
  appId: string | null;
  /** Count this request against the limit on refused ones; the 429 to answer with when it is spent. */
  limit: () => Promise<Response | null>;
  /** Take the count back: the signature held. */
  forgive: () => Promise<void>;
  /** Store the event and queue its jobs in one transaction. A throw answers 500, and HighLevel retries. */
  ingest: (event: GoHighLevelWebhook) => Promise<{ stored: boolean; queued: number }>;
  now?: () => number;
}

const answer = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

function refuse(status: number, error: string, detail: Record<string, unknown> = {}): Response {
  console.warn(logLine({ msg: "gohighlevel webhook rejected", error, ...detail }));
  return answer(status, { ok: false, error, ...detail });
}

/** Acknowledged and dropped: a retry could never make it ours. */
function ignore(reason: string, detail: Record<string, unknown> = {}): Response {
  console.info(logLine({ msg: "gohighlevel webhook ignored", reason, ...detail }));
  return answer(200, { ok: true, ignored: reason });
}

/** The body's bytes, or null past the cap: counted as they arrive, whatever the headers claim. */
async function boundedBody(request: Request): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * POST /api/webhooks/gohighlevel (docs/adr/0018-gohighlevel.md, decision 2). In this order: the limit, the
 * Ed25519 signature over the raw bytes, then parsing, the signed time, whose location it is, and one
 * transaction. Nothing calls HighLevel: the receiver is database-only.
 */
export async function handleGoHighLevelWebhook(
  request: Request,
  config: GoHighLevelWebhookConfig,
): Promise<Response> {
  const limited = await config.limit();
  if (limited) return limited;
  const rawBody = await boundedBody(request);
  if (!rawBody) return refuse(413, "body_too_large");
  const check = verifySignature({
    rawBody,
    signature: request.headers.get(SIGNATURE_HEADER),
    publicKey: config.publicKey,
  });
  if (!check.ok) return refuse(401, "invalid_signature", { reason: check.reason });
  await config.forgive();

  const parsed = parseWebhook(rawBody.toString("utf8"));
  if (parsed.kind === "invalid") return refuse(400, "unreadable", { issues: parsed.issues });
  if (parsed.kind === "ignored") return ignore("event_type", { type: parsed.type });
  const { event } = parsed;
  const fresh = checkFreshness(event.occurredAt, config.now?.());
  if (!fresh.ok) return refuse(401, "invalid_timestamp", { reason: fresh.reason });
  // One key signs every app's webhooks: the signature doesn't say this one is ours.
  if (!config.locationIds.includes(event.locationId)) return ignore("other_location");
  if (config.appId && event.appId && event.appId !== config.appId) return ignore("other_app");

  try {
    return answer(200, { ok: true, ...(await config.ingest(event)) });
  } catch (error) {
    // Nothing was committed. HighLevel retries a 500.
    console.error(
      logLine({
        msg: "gohighlevel webhook not stored",
        error: `${error instanceof Error ? error.name : "Error"}: ${errorText(error, 300)}`,
      }),
    );
    return answer(500, { ok: false, error: "storage_failed" });
  }
}
