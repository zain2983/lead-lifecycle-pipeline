import { errorText, logLine } from "@repo/core";
import {
  type HubSpotWebhookEvent,
  parseWebhookBatch,
  REQUEST_TIMESTAMP_HEADER,
  SIGNATURE_V3_HEADER,
  signedUriFor,
  verifySignatureV3,
} from "@repo/crm-hubspot";
import { boundedBody } from "../bounded-body.ts";

/** HubSpot batches at most 100 events, well under 100 kB; a longer body is refused unread. */
export const MAX_BODY_BYTES = 256 * 1024;

export interface HubSpotWebhookConfig {
  clientSecret: string;
  /** PUBLIC_WEBHOOK_URL: the URL HubSpot was told to call (tunnel locally, production on Vercel). */
  publicWebhookUrl: string;
  now?: () => number;
  /** Count this request against the limit on refused ones; the 429 to answer with when it is spent. */
  limit?: () => Promise<Response | null>;
  /** Take the count back: the signature held. */
  forgive?: () => Promise<void>;
  /** Local live tests only (HUBSPOT_WEBHOOK_CAPTURE_DIR): keep every delivery exactly as received. */
  capture?: (delivery: WebhookCapture) => Promise<void>;
  /**
   * Store the verified batch and enqueue its jobs in one transaction (intake.ts). Its counts go into
   * the 200 answer; a throw answers 500 so HubSpot retries. Unset only in signature-only tests.
   */
  ingest?: (events: HubSpotWebhookEvent[]) => Promise<Record<string, number>>;
}

/** One delivery as received, with what the receiver made of it. */
export interface WebhookCapture {
  receivedAt: string;
  method: string;
  requestUrl: string;
  signedUri: string;
  /** All request headers except cookie and authorization. */
  headers: Record<string, string>;
  rawBody: string;
  status: number;
  response: Record<string, unknown>;
}

/**
 * POST /api/webhooks/hubspot. Verifies signature v3 against the raw body, stores the batch and enqueues
 * its jobs in one transaction (`ingest`), then answers. HubSpot retries any 4xx/5xx or anything slower
 * than 5 s, up to 10 times over 24 hours, so a database failure answers 500 and nothing calls HubSpot
 * inline: the receiver is DB-only.
 */
export async function handleHubSpotWebhook(
  request: Request,
  config: HubSpotWebhookConfig,
): Promise<Response> {
  const receivedAt = new Date().toISOString();
  const limited = await config.limit?.();
  if (limited) return limited;
  // The raw bytes, before any JSON parsing: the signature covers exactly what was sent.
  const bytes = await boundedBody(request, MAX_BODY_BYTES);
  if (!bytes) {
    console.warn(logLine({ msg: "hubspot webhook rejected", reason: "body_too_large" }));
    return Response.json(
      { ok: false, error: "body_too_large" },
      { status: 413, headers: { "cache-control": "no-store" } },
    );
  }
  const rawBody = bytes.toString("utf8");
  const signedUri = signedUriFor(config.publicWebhookUrl, request.url);
  const { status, body } = await evaluate(request, rawBody, signedUri, config);

  if (config.capture) {
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      if (name !== "cookie" && name !== "authorization") headers[name] = value;
    });
    try {
      await config.capture({
        receivedAt,
        method: request.method,
        requestUrl: request.url,
        signedUri,
        headers,
        rawBody,
        status,
        response: body,
      });
    } catch (error) {
      console.warn(logLine({ msg: "hubspot webhook capture failed", error: errorText(error) }));
    }
  }
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function evaluate(
  request: Request,
  rawBody: string,
  signedUri: string,
  config: HubSpotWebhookConfig,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const check = verifySignatureV3({
    method: request.method,
    uri: signedUri,
    rawBody,
    timestamp: request.headers.get(REQUEST_TIMESTAMP_HEADER),
    signature: request.headers.get(SIGNATURE_V3_HEADER),
    clientSecret: config.clientSecret,
    now: config.now?.(),
  });
  if (!check.ok) {
    console.warn(logLine({ msg: "hubspot webhook rejected", reason: check.reason }));
    return { status: 401, body: { ok: false, error: "invalid_signature", reason: check.reason } };
  }
  await config.forgive?.();

  const batch = parseWebhookBatch(rawBody);
  if (!batch.ok) {
    console.warn(logLine({ msg: "hubspot webhook unreadable", error: batch.error }));
    return { status: 400, body: { ok: false, error: batch.error, issues: batch.issues } };
  }

  const types: Record<string, number> = {};
  for (const event of batch.events) {
    types[event.subscriptionType] = (types[event.subscriptionType] ?? 0) + 1;
  }
  if (!config.ingest) {
    console.info(
      logLine({ msg: "hubspot webhook accepted", received: batch.events.length, types }),
    );
    return { status: 200, body: { ok: true, received: batch.events.length } };
  }
  const started = performance.now();
  try {
    const counts = await config.ingest(batch.events);
    const ms = Math.round(performance.now() - started);
    console.info(logLine({ msg: "hubspot webhook accepted", ...counts, types, ms }));
    return { status: 200, body: { ok: true, ...counts } };
  } catch (error) {
    // Nothing was committed. HubSpot retries a 500; the retry stores what this attempt couldn't.
    console.error(
      logLine({
        msg: "hubspot webhook not stored",
        received: batch.events.length,
        error: `${error instanceof Error ? error.name : "Error"}: ${errorText(error, 300)}`,
      }),
    );
    return { status: 500, body: { ok: false, error: "storage_failed" } };
  }
}
