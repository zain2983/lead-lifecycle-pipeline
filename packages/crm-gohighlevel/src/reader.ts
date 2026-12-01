import { HubSpotRateLimiter, type RateLimit } from "@repo/crm-hubspot";
import { z } from "zod";
import { GoHighLevelError } from "./errors.ts";
import { ID_PATTERN } from "./events.ts";
import { GOHIGHLEVEL_API_VERSION, type GoHighLevelTokens } from "./oauth.ts";

/**
 * The two record reads this pipeline makes (docs/adr/0018-gohighlevel.md, decision 7).
 * https://marketplace.gohighlevel.com/docs/ghl/contacts/get-contact,
 * …/ghl/opportunities/get-opportunity and …/other/rate-limits (read 2026-12-01). Never run against
 * HighLevel; `./testing` has a fake.
 */
export interface GoHighLevelReader {
  /** Null: HighLevel has no such contact. */
  contact(locationId: string, contactId: string): Promise<{ email: string | null } | null>;
  /** The opportunity as it is **now**. Null: HighLevel has no such opportunity. */
  opportunity(
    locationId: string,
    opportunityId: string,
  ): Promise<{ contactId: string | null; monetaryValue: number | null } | null>;
}

export const GOHIGHLEVEL_API_BASE_URL = "https://services.leadconnectorhq.com";
/** Half the documented burst limit of 100 requests per 10 seconds, per app and sub-account. */
export const GOHIGHLEVEL_RATE_LIMIT: RateLimit = { maxRequests: 50, windowMs: 10_000 };
/** `X-RateLimit-Interval-Milliseconds` is "always 10000". */
const BURST_WAIT_MS = 10_000;
const DAY_MS = 24 * 60 * 60_000;
const TIMEOUT_MS = 10_000;

const contactSchema = z.looseObject({
  contact: z.looseObject({ locationId: z.string(), email: z.string().nullish() }),
});
const opportunitySchema = z.looseObject({
  opportunity: z.looseObject({
    locationId: z.string(),
    contactId: z.string().nullish(),
    monetaryValue: z.number().nonnegative().nullish(),
  }),
});

export interface ReaderOptions {
  tokens: GoHighLevelTokens;
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  rateLimit?: RateLimit;
}

/** No `Retry-After` is sent: a 429's other headers say which limit, and how long. */
function rateLimitError(headers: Headers): GoHighLevelError {
  if (headers.get("x-ratelimit-daily-remaining") === "0") {
    const reset = Number(headers.get("x-ratelimit-daily-reset"));
    const wait = Number.isFinite(reset) && reset > 0 ? Math.min(reset, DAY_MS) : DAY_MS;
    return new GoHighLevelError("HighLevel's daily limit is used up", "retry_later", 429, wait);
  }
  return new GoHighLevelError(
    "HighLevel's burst limit was reached",
    "rate_limited",
    429,
    BURST_WAIT_MS,
  );
}

export function createGoHighLevelReader(options: ReaderOptions): GoHighLevelReader {
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const limiters = new Map<string, HubSpotRateLimiter>();

  /** One GET as the location's install; a refused token is refreshed once. */
  async function get(locationId: string, path: string, retried = false): Promise<unknown> {
    // A sliding window per location; the class is HubSpot's, the budget HighLevel's.
    let limiter = limiters.get(locationId);
    if (!limiter) {
      limiter = new HubSpotRateLimiter(options.rateLimit ?? GOHIGHLEVEL_RATE_LIMIT);
      limiters.set(locationId, limiter);
    }
    const token = await options.tokens.getAccessToken(locationId);
    const release = await limiter.acquire({ now, sleep });
    let response: Response;
    let body: unknown;
    try {
      response = await send(`${options.baseUrl ?? GOHIGHLEVEL_API_BASE_URL}${path}`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          version: GOHIGHLEVEL_API_VERSION,
        },
        signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
      });
      body = await response.json().catch(() => undefined);
    } catch {
      throw new GoHighLevelError("HighLevel gave no answer", "transient");
    } finally {
      release();
    }
    if (response.ok) return body;
    const { status } = response;
    if (status === 404) return null;
    if (status === 401) {
      options.tokens.invalidate(locationId, token);
      if (!retried) return get(locationId, path, true);
    }
    if (status === 429) {
      const error = rateLimitError(response.headers);
      // Only the short wait holds back the location's other requests; a daily one goes back to the queue.
      if (error.errorClass === "rate_limited") limiter.block(now() + BURST_WAIT_MS);
      throw error;
    }
    const errorClass =
      status === 401
        ? "auth"
        : status === 403
          ? "config"
          : status >= 500
            ? "transient"
            : status === 400 || status === 422
              ? "bad_data"
              : "unclassified";
    throw new GoHighLevelError(`HighLevel answered ${status}`, errorClass, status);
  }

  async function read<T>(
    locationId: string,
    collection: "contacts" | "opportunities",
    recordId: string,
    schema: z.ZodType<T>,
  ): Promise<T | null> {
    // The ID goes into the path.
    if (!ID_PATTERN.test(recordId)) {
      throw new GoHighLevelError("not a HighLevel record ID", "bad_data");
    }
    const body = await get(locationId, `/${collection}/${recordId}`);
    if (body === null) return null;
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new GoHighLevelError("HighLevel's answer has unexpected fields", "unclassified");
    }
    return parsed.data;
  }

  /** A record of another sub-account is never ours to use. */
  const own = <R extends { locationId: string }>(locationId: string, record: R): R => {
    if (record.locationId !== locationId) {
      throw new GoHighLevelError("HighLevel answered for another location", "unclassified");
    }
    return record;
  };

  return {
    async contact(locationId, contactId) {
      const body = await read(locationId, "contacts", contactId, contactSchema);
      if (!body) return null;
      const contact = own(locationId, body.contact);
      return { email: contact.email?.trim().toLowerCase() || null };
    },
    async opportunity(locationId, opportunityId) {
      const body = await read(locationId, "opportunities", opportunityId, opportunitySchema);
      if (!body) return null;
      const found = own(locationId, body.opportunity);
      return { contactId: found.contactId || null, monetaryValue: found.monetaryValue ?? null };
    },
  };
}
