import { z } from "zod";

/**
 * Environment variables, validated with zod. Every runtime parses only the groups it needs, and fails fast
 * at start-up with a readable list of what is missing. See `.env.example` for which runtime needs which group.
 */

const postgresUrl = z
  .string()
  .regex(/^postgres(ql)?:\/\//, "must be a postgres:// or postgresql:// connection string");

/** HubSpot webhook receiver (web) and `pnpm hs:replay`: just what signature v3 needs. */
const hubspotWebhook = z.object({
  HUBSPOT_CLIENT_SECRET: z.string().min(1),
  /** The exact URL HubSpot calls. Signature v3 is checked against this, never against the Host header. */
  PUBLIC_WEBHOOK_URL: z.url(),
  /**
   * Local live tests only: an absolute directory outside the repo where every delivery is written as
   * received (headers, raw body, verdict). Never set on Vercel.
   */
  HUBSPOT_WEBHOOK_CAPTURE_DIR: z.string().min(1).optional(),
});

/** Token refresh (local worker, Actions): what the refresh grant and the stored token need. */
const hubspotTokenRefresh = z.object({
  HUBSPOT_CLIENT_ID: z.string().min(1),
  HUBSPOT_CLIENT_SECRET: z.string().min(1),
  /** Optional override of HubSpot's token endpoint, for offline tests against a local fake. */
  HUBSPOT_OAUTH_TOKEN_URL: z.url().default("https://api.hubapi.com/oauth/v3/token"),
  /** 32 bytes, base64. Encrypts the stored OAuth refresh token (AES-256-GCM). */
  TOKEN_ENCRYPTION_KEY: z.base64().refine((v) => Buffer.from(v, "base64").length === 32, {
    message: "must decode to exactly 32 bytes",
  }),
});

/**
 * HubSpot portal IDs (comma-separated) whose installs may start from HubSpot's own Install button,
 * without our `state`. Empty or unset: only installs started at /api/hubspot/oauth/start are accepted
 * (docs/adr/0006-hubspot-initiated-installs.md).
 */
const knownPortalIds = z
  .string()
  .optional()
  .transform((value, ctx) => {
    const ids = (value ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    for (const id of ids) {
      if (!/^[1-9]\d{0,18}$/.test(id)) {
        ctx.addIssue({ code: "custom", message: `not a portal ID: ${id}` });
        return z.NEVER;
      }
    }
    return ids.map((id) => BigInt(id));
  });

/** OAuth install and token refresh (web). */
const hubspotOAuth = hubspotTokenRefresh.extend({
  /**
   * Sent as `redirect_uri` to the authorize URL and again to the token endpoint, so it must be one of the
   * app's `redirectUrls` exactly: http://localhost:3100/api/hubspot/oauth/callback locally.
   */
  HUBSPOT_REDIRECT_URI: z.url(),
  HUBSPOT_KNOWN_PORTAL_IDS: knownPortalIds,
});

/** An optional value: an empty line in `.env` counts as unset. */
const optional = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined);

export const envGroups = {
  /** Runtime connection (Vercel, local worker): the transaction pooler in production. */
  database: z.object({
    DATABASE_URL: postgresUrl,
  }),
  /**
   * OpenTelemetry traces (docs/adr/0022). All optional: tracing is off unless the endpoint is set. The
   * exporter itself also reads the standard OTEL_EXPORTER_OTLP_HEADERS.
   */
  otel: z.object({
    OTEL_EXPORTER_OTLP_ENDPOINT: optional,
    /** Head-sampling ratio of new traces, 0 to 1. A trace that arrives sampled is always followed. */
    OTEL_TRACES_SAMPLER_ARG: optional,
  }),
  /**
   * Sentry (docs/adr/0023-sentry.md). Each app has its own project and DSN; unset, that app's SDK is off and
   * nothing else changes. `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` are read by the source-map
   * upload at build time only (apps/web/next.config.ts), never at runtime, so they are not here.
   */
  sentry: z.object({
    /** The web app's project (server, edge and, inlined at build time, the browser). */
    SENTRY_DSN_WEB: optional.pipe(z.url().optional()),
    /** The worker and the `ops` commands' project. */
    SENTRY_DSN_WORKER: optional.pipe(z.url().optional()),
    /** Overrides `VERCEL_ENV` / `NODE_ENV`. Actions sets `production`. */
    SENTRY_ENVIRONMENT: optional,
  }),
  /** CLI, migrations and long-running workers: the session pooler in production. */
  databaseDirect: z.object({
    DIRECT_URL: postgresUrl,
  }),
  app: z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PUBLIC_BASE_URL: z.url(),
  }),
  hubspotWebhook,
  hubspotOAuth,
  hubspotTokenRefresh,
  /** Everything above: the web app as a whole. */
  hubspot: hubspotWebhook.extend(hubspotOAuth.shape),
  /** Both test accounts' service keys (the daily `hs:ping` keep-alive). */
  hubspotServiceKeys: z.object({
    HUBSPOT_SERVICE_KEY_DEMO: z.string().min(1),
    HUBSPOT_SERVICE_KEY_EVAL: z.string().min(1),
  }),
  /** One account at a time: `pnpm hs:setup` / `hs:seed --account demo|eval`. */
  hubspotServiceKeyDemo: z.object({ HUBSPOT_SERVICE_KEY_DEMO: z.string().min(1) }),
  hubspotServiceKeyEval: z.object({ HUBSPOT_SERVICE_KEY_EVAL: z.string().min(1) }),
  /** HubSpot's REST API. Override only to point a CLI at a local fake (tests, offline evidence). */
  hubspotApi: z.object({
    HUBSPOT_API_BASE_URL: z.url().default("https://api.hubapi.com"),
    /**
     * This process's share of one account's burst limit, as `requests/milliseconds` (e.g. `50/10000`, the
     * default: half of the lowest documented tier). Each process counts on its own.
     */
    HUBSPOT_RATE_LIMIT: z
      .string()
      .optional()
      .transform((value, ctx) => {
        const text = value?.trim();
        if (!text) return undefined;
        const match = /^([1-9]\d{0,6})\/([1-9]\d{0,6})$/.exec(text);
        if (!match) {
          ctx.addIssue({ code: "custom", message: "must be requests/milliseconds, e.g. 50/10000" });
          return z.NEVER;
        }
        return { maxRequests: Number(match[1]), windowMs: Number(match[2]) };
      }),
  }),
  /** The local Sim instance. Only the local worker talks to it (ADR 0003). */
  sim: z.object({
    SIM_BASE_URL: z.url().default("http://localhost:3000"),
    /** A personal API key: saving workflow source and running a pinned version need one. */
    SIM_API_KEY: z.string().min(1),
    /** Listing paused runs (GET /api/v2/workflows/runs/paused) needs the workspace. */
    SIM_WORKSPACE_ID: z.string().min(1),
  }),
  /** What the local worker's triage job runs: one deployed version of sim/lead-triage, for one portal. */
  simTriage: z.object({
    SIM_TRIAGE_WORKFLOW_ID: z.string().min(1),
    /** The deployment version to run (`run.version`). Part of every run ID. */
    SIM_TRIAGE_WORKFLOW_VERSION: z.coerce.number().int().positive(),
    /**
     * The portal the workflow's HubSpot credential belongs to. Contacts of any other portal are never sent
     * to Sim, which would read and write them in the wrong account.
     */
    SIM_TRIAGE_PORTAL_ID: z
      .string()
      .regex(/^[1-9]\d{0,18}$/, "must be a portal ID")
      .transform((value) => BigInt(value)),
  }),
  simApprovals: z.object({
    /** Shared secret the Human block's notification webhook sends to /api/sim/approvals. */
    SIM_APPROVAL_SECRET: z.string().min(24),
  }),
  /**
   * Ticket triage (docs/adr/0019-ticket-triage.md): the local fake helpdesk and the version of
   * sim/ticket-triage it starts.
   */
  helpdesk: z.object({
    SIM_TICKET_WORKFLOW_ID: z.string().min(1),
    SIM_TICKET_WORKFLOW_VERSION: z.coerce.number().int().positive(),
    /** The bearer token for ticket reads and writes; also a Sim workspace secret. */
    HELPDESK_TOKEN: z.string().min(24),
    HELPDESK_PORT: z.coerce.number().int().min(1).max(65535).default(3110),
  }),
  /** Approve and Reject on the console's Approvals page (web). */
  consoleAdmin: z.object({
    ADMIN_PASSCODE: z.string().min(16),
  }),
  /**
   * The demo sites' lead form (web and booking). All optional: without a Turnstile secret `/api/lead`
   * refuses every submission, and without a form portal no lead is sent to HubSpot.
   */
  leadForm: z.object({
    TURNSTILE_SITE_KEY: optional,
    TURNSTILE_SECRET_KEY: optional,
    /**
     * The Tag Manager container the non-sensitive demo sites load after capture starts (integrations/gtm).
     * Unset: no page loads Tag Manager and the CSP names none of its hosts.
     */
    GTM_CONTAINER_ID: optional.pipe(
      z
        .string()
        .regex(/^GTM-[A-Z0-9]{4,12}$/, "a Tag Manager container ID looks like GTM-XXXXXXX")
        .optional(),
    ),
    /** Live leads accepted per UTC day; after that the form shows a recorded run. */
    LEAD_DAILY_CAP: z
      .string()
      .optional()
      .transform((value) => (value?.trim() ? Number(value) : 20))
      .pipe(z.number().int().min(0).max(10_000)),
    /** The HubSpot portal web-form leads are upserted into (the `demo` test account). */
    HUBSPOT_FORM_PORTAL_ID: optional.pipe(
      z
        .string()
        .regex(/^[1-9]\d{0,18}$/, "must be a portal ID")
        .transform((value) => BigInt(value))
        .optional(),
    ),
    /**
     * The second domain: the booking page, reached through decorated links. Unset: `127.0.0.1:3100`
     * locally, and the same origin on Vercel.
     */
    BOOKING_BASE_URL: optional.pipe(z.url().optional()),
  }),
  /**
   * Multiplies the public routes' rate limits, for the browser tests, which all come from one address. Read
   * only off Vercel (apps/web/lib/rate-limit.ts).
   */
  rateLimit: z.object({ RATE_LIMIT_SCALE: optional }),
  /**
   * Alerts (reconcile.yml, the sweeper, `ops alerts`). Each is off while unset, and each URL is a secret.
   */
  alerts: z.object({
    /** A Slack incoming webhook. */
    SLACK_WEBHOOK_URL: optional.pipe(z.url().optional()),
    /** A Sentry cron monitor's check-in URL, for the reconciliation job. */
    SENTRY_CRON_URL: optional.pipe(z.url().optional()),
  }),
  /**
   * What starts the hosted sweeper (sweeper.yml sets it from the repository variable). `pg_cron`: the database
   * job does, and the `ops-sweep` monitor expects a run every 10 minutes (docs/adr/0024-sweep-dispatch.md).
   * Anything else: GitHub's schedule only.
   */
  sweepDispatch: z.object({ SWEEP_DISPATCH: optional }),
  /** sweeper.yml's heartbeat step (Actions only): unset, the ping is skipped. */
  betterStack: z.object({
    BETTERSTACK_HEARTBEAT_URL: z.url().optional(),
  }),
  /**
   * Conversion delivery to Meta (local worker, Actions). All optional: a destination with a value missing
   * isn't configured, and its events wait. A demo-only dataset, never a real pixel.
   */
  metaCapi: z.object({
    META_DATASET_ID: optional,
    META_CAPI_TOKEN: optional,
    META_TEST_EVENT_CODE: optional,
    /** Override only to point at a local fake. */
    META_GRAPH_BASE_URL: optional,
  }),
  /**
   * Conversion delivery to Microsoft Advertising (local worker, Actions; ADR 0016). All optional: with a
   * value missing, its conversions are withheld as `destination_not_configured`.
   */
  microsoftAds: z.object({
    MSADS_CUSTOMER_ID: optional,
    MSADS_ACCOUNT_ID: optional,
    MSADS_DEVELOPER_TOKEN: optional,
    MSADS_CLIENT_ID: optional,
    MSADS_CLIENT_SECRET: optional,
    MSADS_REFRESH_TOKEN: optional,
    /** Overrides only to point at a local fake. */
    MSADS_TOKEN_URL: optional,
    MSADS_API_BASE_URL: optional,
  }),
  /** Conversion delivery to TikTok. Same rule as `microsoftAds`. A demo-only pixel, never a real one. */
  tiktokEvents: z.object({
    TIKTOK_PIXEL_CODE: optional,
    TIKTOK_ACCESS_TOKEN: optional,
    TIKTOK_TEST_EVENT_CODE: optional,
    /** Override only to point at a local fake. */
    TIKTOK_API_BASE_URL: optional,
  }),
  /** Conversion delivery to Google (local worker, Actions). Same rule as `metaCapi`. */
  googleDataManager: z.object({
    GADS_MANAGER_ID: optional,
    GADS_CLIENT_ID: optional,
    /** `name:id` pairs, comma-separated: each conversion action's name and its ID. */
    GADS_CONVERSION_ACTION_IDS: optional,
    GOOGLE_OAUTH_CLIENT_ID: optional,
    GOOGLE_OAUTH_CLIENT_SECRET: optional,
    GOOGLE_OAUTH_REFRESH_TOKEN: optional,
    /** Overrides only to point at a local fake. */
    GOOGLE_OAUTH_TOKEN_URL: optional,
    GADS_API_BASE_URL: optional,
  }),
  /** What HubSpot's webhooks need for the conversion mapping (docs/signal-design.md, section 6). */
  conversionMapping: z.object({
    /** `portalId:sourceId` pairs: the sales simulator's own service key. */
    HUBSPOT_SALES_SIM_SOURCE_IDS: optional,
    /** `portalId:sourceId` pairs of keys that sync or seed. None may also be a simulator key. */
    HUBSPOT_INTEGRATION_SOURCE_IDS: optional,
    /** `portalId:stageId` pairs: each account's custom "Meeting showed" deal stage. */
    HUBSPOT_SHOWED_STAGE_IDS: optional,
  }),
  /**
   * Salesforce Change Data Capture (docs/salesforce-cdc.md). All optional; without an org ID it isn't set up.
   * Comma-separated lists; user IDs are the 18-character ones change events carry.
   */
  salesforceMapping: z.object({
    SALESFORCE_ORG_ID: optional,
    /** Users this project's own writes are made as. Required with an org ID. */
    SALESFORCE_INTEGRATION_USER_IDS: optional,
    /** `Sforce-Call-Options` client names of this project's own API calls. */
    SALESFORCE_CLIENT_NAMES: optional,
    SALESFORCE_SALES_USER_IDS: optional,
    SALESFORCE_SALES_SIM_USER_IDS: optional,
    /** `changeOrigin` clients that mean a person in the UI. */
    SALESFORCE_PERSON_CLIENT_NAMES: optional,
    SALESFORCE_MQL_LEAD_STATUSES: optional,
    SALESFORCE_SQL_LEAD_STATUSES: optional,
    SALESFORCE_SHOWED_STAGES: optional,
    SALESFORCE_WON_STAGES: optional,
  }),
  /**
   * GoHighLevel's webhook receiver (web; docs/gohighlevel.md). Without both, `/api/webhooks/gohighlevel`
   * answers 503.
   */
  gohighlevelWebhook: z.object({
    /** HighLevel's published Ed25519 public key, PEM (`\n` for newlines in one line). Not a secret. */
    GHL_WEBHOOK_PUBLIC_KEY: z.string().min(1),
    /** Sub-account IDs whose events are taken, comma-separated. */
    GHL_LOCATION_IDS: z.string().min(1),
    /** Optional: a body naming another app is dropped. */
    GHL_APP_ID: optional,
  }),
  /**
   * Typeform's webhook receiver (web; docs/typeform.md). Without both, `/api/webhooks/typeform` answers 503.
   */
  typeformWebhook: z.object({
    /** The secret set on the form's webhook: Typeform signs each delivery with it. */
    TYPEFORM_WEBHOOK_SECRET: z.string().min(24),
    /** JSON: Typeform form ID to `{ "site": …, "fields": { "consent": "<field ref or ID>", … } }`. */
    TYPEFORM_FORMS: z.string().min(1),
  }),
  /**
   * What GoHighLevel's changes need for the conversion mapping (local worker, Actions). All optional;
   * without a location ID it isn't set up. Comma-separated IDs; a pipeline or stage is in one list only.
   */
  gohighlevelMapping: z.object({
    GHL_LOCATION_IDS: optional,
    /** Pipelines whose stages and status only people change. Nothing outside the two lists converts. */
    GHL_SALES_PIPELINE_IDS: optional,
    GHL_SIM_PIPELINE_IDS: optional,
    GHL_MQL_STAGE_IDS: optional,
    GHL_SQL_STAGE_IDS: optional,
    GHL_SHOWED_STAGE_IDS: optional,
    GHL_WON_STAGE_IDS: optional,
  }),
  /** Record reads as the Marketplace app (worker). Optional: without them nothing is read back. */
  gohighlevelOAuth: z.object({
    GHL_CLIENT_ID: optional,
    GHL_CLIENT_SECRET: optional,
    /** Overrides only to point at a local fake. */
    GHL_TOKEN_URL: optional,
    GHL_API_BASE_URL: optional,
  }),
  /** The install command: it encrypts the refresh token with the same key as HubSpot's. */
  gohighlevelInstall: z.object({
    TOKEN_ENCRYPTION_KEY: hubspotTokenRefresh.shape.TOKEN_ENCRYPTION_KEY,
  }),
  /**
   * The sales simulator (`pnpm scenario sales`). Its own key where one exists; otherwise it writes with
   * the demo key, and those writes never count as sales outcomes.
   */
  salesSimulator: z.object({
    HUBSPOT_SERVICE_KEY_DEMO: z.string().min(1),
    HUBSPOT_SALES_SIM_KEY_DEMO: optional,
  }),
} as const;

export type EnvGroup = keyof typeof envGroups;

type Shape<G extends EnvGroup> = z.infer<(typeof envGroups)[G]>;
type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (
  x: infer I,
) => void
  ? I
  : never;
export type Env<G extends EnvGroup> = UnionToIntersection<Shape<G>>;

export class EnvError extends Error {
  override name = "EnvError";
}

/**
 * Parse the named groups from `source` (default `process.env`). Throws `EnvError` listing every problem
 * at once, so a misconfigured deploy fails at start-up rather than at the first request.
 */
export function loadEnv<const G extends EnvGroup>(
  groups: readonly G[],
  source: Record<string, string | undefined> = process.env,
): Env<G> {
  let schema = z.object({});
  for (const group of groups) {
    schema = schema.extend(envGroups[group].shape);
  }
  const result = schema.safeParse(source);
  if (!result.success) {
    throw new EnvError(
      `Invalid environment for [${groups.join(", ")}]:\n${z.prettifyError(result.error)}`,
    );
  }
  return result.data as Env<G>;
}
