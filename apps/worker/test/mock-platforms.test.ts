import { HubSpotClient, upsertContactsByEmail } from "@repo/crm-hubspot";
import {
  buildIngestRequest,
  createDataManagerClient,
  type GoogleConversion,
  refreshTokenSource,
} from "@repo/dest-google-datamanager";
import { buildMetaEvent, createMetaClient, type MetaConversion } from "@repo/dest-meta-capi";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkRequest } from "../src/load/contracts.ts";
import { NO_FAULTS, RETRY_AFTER_SECONDS } from "../src/load/faults.ts";
import {
  HARNESS_HEADER,
  MOCK_GOOGLE_REFRESH_TOKEN,
  MOCK_META_DATASET,
  MOCK_META_TOKEN,
  MOCK_SERVICE_KEY,
  startMockPlatforms,
} from "../src/load/mock-platforms.ts";

/** PLAN Phase 14.1's mock contract servers, driven by the real clients. No database, nothing leaves. */
let mock: Awaited<ReturnType<typeof startMockPlatforms>>;

beforeAll(async () => {
  mock = await startMockPlatforms({ seed: 1, hangMs: 400 });
});
afterAll(async () => {
  await mock?.close();
});

const eventTime = new Date(Date.now() - 3 * 86_400_000);
const metaInput: MetaConversion = {
  eventId: "e".repeat(64),
  action: "sql_accepted",
  sensitive: false,
  websiteEvent: false,
  eventTime,
  value: 520,
  limitedDataUse: false,
  user: { emailSha256: ["a".repeat(64)], fbc: "fb.1.1795170000000.synthetic-fbclid-AbC" },
};
const metaEvent = (over: Partial<MetaConversion> = {}) => {
  const built = buildMetaEvent({ ...metaInput, ...over });
  if (!built.ok) throw new Error(built.problems.join("; "));
  return built.event;
};
/**
 * The clients' time limit where an answer is expected: far above what a loaded CI runner takes. Only the
 * no-answer case uses a short one (below the mock's `hangMs`).
 */
const ANSWERS_MS = 10_000;
const GIVES_UP_MS = 200;
const meta = (timeoutMs = ANSWERS_MS) =>
  createMetaClient({
    datasetId: MOCK_META_DATASET,
    accessToken: MOCK_META_TOKEN,
    testEventCode: "MOCK1",
    baseUrl: mock.urls.meta,
    timeoutMs,
  });

const conversion: GoogleConversion = {
  eventId: "f".repeat(64),
  eventTime,
  value: 520,
  clickIds: { gclid: "synthetic-gclid-mock" },
  consent: { adUserData: "granted", adPersonalization: "denied" },
};
const destination = {
  loginAccountId: "1111111111",
  operatingAccountId: "2222222222",
  conversionActionId: "101",
};
const google = () =>
  createDataManagerClient({
    baseUrl: mock.urls.google,
    timeoutMs: ANSWERS_MS,
    tokens: refreshTokenSource({
      clientId: "id",
      clientSecret: "secret",
      refreshToken: MOCK_GOOGLE_REFRESH_TOKEN,
      tokenUrl: `${mock.urls.google}/token`,
    }),
  });

const hubspot = (headers: Record<string, string> = {}) =>
  new HubSpotClient({
    token: MOCK_SERVICE_KEY,
    baseUrl: mock.urls.hubspot,
    maxRetries: 0,
    fetch: (input, init) =>
      fetch(input, {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), ...headers },
      }),
  });

const post = (platform: "meta" | "google", body: unknown) =>
  checkRequest(platform, {
    method: "POST",
    url: new URL(platform === "meta" ? "http://m/v27.0/1/events" : "http://g/v1/events:ingest"),
    contentType: "application/json",
    body: JSON.stringify(body),
  });

describe("request contracts", () => {
  it("take what the payload builders make", () => {
    const events = [
      metaEvent(),
      metaEvent({
        action: "lead",
        websiteEvent: true,
        eventSourceUrl: "https://quillmark.example.com/demo",
        user: { ...metaInput.user, clientUserAgent: "synthetic-agent/1.0" },
      }),
    ];
    expect(post("meta", { data: events, test_event_code: "T", access_token: "a" })).toMatchObject({
      ok: true,
    });
    const built = buildIngestRequest(destination, [conversion], { validateOnly: true });
    if (!built.ok) throw new Error("not built");
    expect(post("google", built.request)).toMatchObject({ ok: true });
  });

  it("refuse a changed shape, naming fields and never values", () => {
    const built = buildIngestRequest(destination, [conversion], { validateOnly: false });
    if (!built.ok) throw new Error("not built");
    const withUserData = {
      ...built.request,
      events: [{ ...built.request.events[0], userData: { email: "x@example.com" } }],
    };
    const refused = post("google", withUserData);
    expect(refused).toMatchObject({ ok: false, problem: "events.0: unrecognized_keys" });
    expect(JSON.stringify(refused)).not.toContain("x@example.com");
    const plain = { ...metaEvent(), user_data: { em: ["x@example.com"] } };
    expect(post("meta", { data: [plain], test_event_code: "T", access_token: "a" })).toMatchObject({
      ok: false,
    });
  });
});

describe("mock servers", () => {
  it("answer the real clients with each platform's success shape", async () => {
    mock.setFaults(NO_FAULTS);
    expect(await meta().send([metaEvent()])).toMatchObject({ status: "accepted" });
    const sent = await google().ingest(destination, [conversion], { validateOnly: false });
    if (sent.status !== "processing") throw new Error(sent.status);
    expect(await google().retrieveStatus(sent.requestId)).toMatchObject({
      status: "answered",
      outcome: { state: "accepted" },
    });
    expect(mock.stats().violations).toEqual([]);
    expect(mock.stats().meta.storedEvents).toBe(1);
    expect(mock.stats().google.acceptedTransactions).toBe(1);
  });

  it("limit rates with a 429 and Retry-After, in the platform's error shape", async () => {
    mock.setFaults({ ...NO_FAULTS, rateLimited: 1 });
    expect(await meta().send([metaEvent()])).toMatchObject({
      status: "rejected",
      errorClass: "rate_limited",
      httpStatus: 429,
    });
    expect(await google().ingest(destination, [conversion], { validateOnly: false })).toMatchObject(
      { status: "rejected", errorClass: "rate_limited" },
    );
    const answer = await fetch(`${mock.urls.meta}/v27.0/${MOCK_META_DATASET}/events`, {
      method: "POST",
      body: new URLSearchParams({
        data: JSON.stringify([metaEvent()]),
        test_event_code: "T",
        access_token: MOCK_META_TOKEN,
      }),
    });
    expect(answer.headers.get("retry-after")).toBe(String(RETRY_AFTER_SECONDS));
    expect(answer.headers.get("x-mock-platform")).toBe("1");
  });

  it("fail with a 5xx and with no answer, which the clients call unknown", async () => {
    mock.setFaults({ ...NO_FAULTS, serverError: 1 });
    expect(await meta().send([metaEvent()])).toMatchObject({
      status: "unknown",
      errorClass: "transient",
    });
    mock.setFaults({ ...NO_FAULTS, timeout: 1 });
    expect(await meta(GIVES_UP_MS).send([metaEvent()])).toMatchObject({
      status: "unknown",
      httpStatus: null,
    });
  });

  it("spare the harness's own HubSpot writes", async () => {
    mock.setFaults({ ...NO_FAULTS, badData: 1 });
    const contact = [{ email: "mock.contact@example.com", properties: {} }];
    await expect(upsertContactsByEmail(hubspot(), contact)).rejects.toThrow(/400/);
    const spared = await upsertContactsByEmail(hubspot({ [HARNESS_HEADER]: "1" }), contact);
    expect(spared.counts.created).toBe(1);
    mock.setFaults(NO_FAULTS);
  });
});
