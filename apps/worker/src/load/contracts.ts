import { CURRENCY } from "@repo/core";
import { HUBSPOT_API_VERSION } from "@repo/crm-hubspot";
import { META_API_VERSION, META_MAX_EVENTS } from "@repo/dest-meta-capi";
import { z } from "zod";

/**
 * The request contracts the load test's mock servers enforce: the shapes our own clients are documented to
 * send (packages/destinations golden payloads, packages/crm-hubspot). Strict: a field we don't send, or
 * one in the wrong shape, is a violation. They are our reading of the platforms' reference pages, not the
 * platforms' validators.
 */
export type Platform = "hubspot" | "meta" | "google";

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const digits = z.string().regex(/^\d+$/);
const text = z.string().min(1);

const metaEvent = z
  .strictObject({
    event_name: text,
    event_time: z.number().int().positive(),
    event_id: text,
    action_source: z.enum(["website", "system_generated"]),
    event_source_url: z.url().optional(),
    user_data: z
      .strictObject({
        em: z.array(sha256).min(1).optional(),
        ph: z.array(sha256).min(1).optional(),
        fbc: z.string().startsWith("fb.").optional(),
        fbp: z.string().startsWith("fb.").optional(),
        client_user_agent: text.optional(),
        client_ip_address: text.optional(),
      })
      .refine((user) => Object.keys(user).length > 0, "user_data is empty"),
    custom_data: z
      .strictObject({ value: z.number().nonnegative(), currency: z.literal(CURRENCY) })
      .optional(),
    data_processing_options: z.tuple([z.literal("LDU")]).optional(),
    data_processing_options_country: z.literal(0).optional(),
    data_processing_options_state: z.literal(0).optional(),
  })
  .refine(
    (e) =>
      e.action_source !== "website" || Boolean(e.event_source_url && e.user_data.client_user_agent),
    "a website event needs event_source_url and client_user_agent",
  );

/** The decoded form body of `POST /{version}/{dataset}/events`. */
export const metaForm = z.strictObject({
  data: z.array(metaEvent).min(1).max(META_MAX_EVENTS),
  test_event_code: text,
  access_token: text,
});

const account = z.strictObject({ accountType: z.literal("GOOGLE_ADS"), accountId: digits });
const consent = z.enum(["CONSENT_GRANTED", "CONSENT_DENIED", "CONSENT_STATUS_UNSPECIFIED"]);

const googleEvent = z
  .strictObject({
    transactionId: text,
    eventTimestamp: z.iso.datetime(),
    eventSource: z.literal("WEB"),
    adIdentifiers: z.union([
      z.strictObject({ gclid: text }),
      z.strictObject({ gbraid: text }),
      z.strictObject({ wbraid: text }),
    ]),
    conversionValue: z.number().nonnegative().optional(),
    currency: z.literal(CURRENCY).optional(),
    consent: z.strictObject({ adUserData: consent, adPersonalization: consent }),
  })
  .refine(
    (e) => (e.conversionValue === undefined) === (e.currency === undefined),
    "conversionValue and currency go together",
  );

export const googleIngest = z.strictObject({
  destinations: z.tuple([
    z.strictObject({
      operatingAccount: account,
      loginAccount: account,
      productDestinationId: digits,
    }),
  ]),
  events: z.array(googleEvent).min(1).max(2_000),
  validateOnly: z.boolean(),
});

export const refreshGrant = z.strictObject({
  grant_type: z.literal("refresh_token"),
  client_id: text,
  client_secret: text,
  refresh_token: text,
});

const properties = z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), z.string());

const batchRead = z.strictObject({
  idProperty: z.literal("email"),
  properties: z.array(text).min(1),
  propertiesWithHistory: z.array(text),
  inputs: z
    .array(z.strictObject({ id: z.email() }))
    .min(1)
    .max(100),
});

const batchUpsert = z.strictObject({
  inputs: z
    .array(z.strictObject({ idProperty: z.literal("email"), id: z.email(), properties }))
    .min(1)
    .max(100),
});

const contactChange = z.strictObject({ properties });
const dealCreate = z.strictObject({
  properties,
  associations: z.array(z.looseObject({ to: z.strictObject({ id: digits }) })).optional(),
});
const noBody = z.null();
const anyBody = z.unknown();

interface Route {
  method: string;
  path: RegExp;
  body: z.ZodType;
  /** Query parameters the request must carry. */
  query?: readonly string[];
  /** A name for the counts. */
  name: string;
}

const crm = `/crm/objects/${HUBSPOT_API_VERSION}`;
const route = (method: string, path: string, name: string, body: z.ZodType, query?: string[]) => ({
  method,
  path: new RegExp(`^${path}$`),
  name,
  body,
  query,
});

export const ROUTES: Record<Platform, readonly Route[]> = {
  hubspot: [
    route("POST", "/oauth/v3/token", "token", refreshGrant),
    route("GET", `${crm}/contacts/\\d+`, "contact.read", noBody, ["properties"]),
    route("GET", `${crm}/0-3/\\d+`, "deal.read", noBody, ["properties", "associations"]),
    route("POST", `${crm}/contacts/batch/read`, "contact.batch_read", batchRead),
    route("POST", `${crm}/contacts/batch/upsert`, "contact.batch_upsert", batchUpsert),
    // Set-up and the sales simulator's writes.
    route("PATCH", `${crm}/contacts/\\d+`, "contact.update", contactChange),
    route("POST", `${crm}/0-3`, "deal.create", dealCreate),
    route("GET", `/crm/properties/${HUBSPOT_API_VERSION}/contacts.*`, "property.read", noBody),
    route("POST", `/crm/properties/${HUBSPOT_API_VERSION}/contacts.*`, "property.write", anyBody),
    route("PATCH", `/crm/properties/${HUBSPOT_API_VERSION}/contacts.*`, "property.write", anyBody),
  ],
  meta: [route("POST", `/${META_API_VERSION}/\\d+/events`, "events", metaForm)],
  google: [
    route("POST", "/token", "token", refreshGrant),
    route("POST", "/v1/events:ingest", "ingest", googleIngest),
    route("GET", "/v1/requestStatus:retrieve", "status", noBody, ["requestId"]),
  ],
};

export type ContractResult =
  | { ok: true; name: string; body: unknown }
  | { ok: false; name: string; problem: string };

/** The body as the contract sees it: form bodies are decoded, empty ones are null. */
function decode(platform: Platform, path: string, contentType: string, raw: string): unknown {
  if (raw === "") return null;
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = Object.fromEntries(new URLSearchParams(raw));
    if (platform === "meta" && typeof form.data === "string") {
      return { ...form, data: JSON.parse(form.data) };
    }
    return form;
  }
  if (!contentType.includes("application/json")) {
    throw new Error(`${path}: unexpected content type "${contentType}"`);
  }
  return JSON.parse(raw);
}

/** Check one request. The problem names fields only, never their values. */
export function checkRequest(
  platform: Platform,
  request: { method: string; url: URL; contentType: string; body: string },
): ContractResult {
  const { method, url } = request;
  const found = ROUTES[platform].find((r) => r.method === method && r.path.test(url.pathname));
  if (!found) return { ok: false, name: "unknown", problem: `no route ${method} ${url.pathname}` };
  const missing = found.query?.filter((q) => !url.searchParams.get(q)) ?? [];
  if (missing.length > 0) {
    return { ok: false, name: found.name, problem: `missing query: ${missing.join(", ")}` };
  }
  let body: unknown;
  try {
    body = decode(platform, url.pathname, request.contentType, request.body);
  } catch {
    return { ok: false, name: found.name, problem: "the body can't be decoded" };
  }
  const parsed = found.body.safeParse(body);
  if (parsed.success) return { ok: true, name: found.name, body };
  const problem = parsed.error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.code}`)
    .join("; ");
  return { ok: false, name: found.name, problem };
}
