import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * An in-process stand-in for the Data Manager API's `events:ingest` and `requestStatus:retrieve`, and for
 * Google's token endpoint, for tests only. **Nothing it returns is a Google response.** Shapes follow the
 * reference pages; error texts are its own, and the code under test must not depend on them. Every answer
 * carries `x-fake-datamanager: 1`, and request IDs start `FAKE-`.
 */
export type FakeRequestResult =
  | "SUCCESS"
  | "PARTIAL_SUCCESS"
  | "FAILED"
  | "PROCESSING"
  | "TOO_RECENT_CLICK";

export type FakeGoogleAnswer = { status: number; body: unknown } | "hang";

export interface FakeIngest {
  requestId: string | null;
  validateOnly: boolean;
  body: {
    destinations?: unknown[];
    events?: Record<string, unknown>[];
    validateOnly?: boolean;
  };
}

export async function startFakeDataManager(
  options: {
    accessToken?: string;
    refreshToken?: string;
    /** How many polls answer PROCESSING before the result. */
    processingPolls?: number;
  } = {},
) {
  const accessToken = options.accessToken ?? "fake-access-token";
  const refreshToken = options.refreshToken ?? "fake-refresh-token";
  const ingests: FakeIngest[] = [];
  const polls: string[] = [];
  /** What each later ingest ends as, in order; SUCCESS once the list is empty. */
  const results: FakeRequestResult[] = [];
  const byRequest = new Map<string, { result: FakeRequestResult; polled: number; rows: number }>();
  const faults: { path: string; answer: FakeGoogleAnswer }[] = [];
  const hanging: ServerResponse[] = [];
  let next = 0;

  const invalid = (violations: { field: string; description: string }[]) => ({
    status: 400,
    body: {
      error: {
        code: 400,
        message: "There was a problem with the request. (fake)",
        status: "INVALID_ARGUMENT",
        details: [
          { "@type": "type.googleapis.com/google.rpc.BadRequest", fieldViolations: violations },
        ],
      },
    },
  });

  function violations(body: FakeIngest["body"]) {
    const found: { field: string; description: string }[] = [];
    const add = (field: string, description: string) => found.push({ field, description });
    if (!body.destinations?.length) add("destinations", "required");
    if (!body.events?.length) add("events", "required");
    body.events?.forEach((event, i) => {
      if (typeof event.eventTimestamp !== "string") add(`events[${i}].event_timestamp`, "required");
      const ids = event.adIdentifiers as Record<string, unknown> | undefined;
      if (!ids?.gclid && !ids?.gbraid && !ids?.wbraid) add(`events[${i}].ad_identifiers`, "empty");
    });
    return found;
  }

  function statusBody(entry: { result: FakeRequestResult; polled: number; rows: number }) {
    const processing = entry.polled <= (options.processingPolls ?? 0);
    const result = processing ? "PROCESSING" : entry.result;
    const errorCounts = (reason: string, recordCount: number) => ({
      errorInfo: { errorCounts: [{ reason, recordCount: String(recordCount) }] },
    });
    return {
      requestStatusPerDestination: [
        {
          destination: { productDestinationId: "1" },
          requestStatus: result === "TOO_RECENT_CLICK" ? "FAILED" : result,
          ...(result === "FAILED"
            ? errorCounts("PROCESSING_ERROR_REASON_INVALID_GCLID", entry.rows)
            : {}),
          ...(result === "TOO_RECENT_CLICK"
            ? errorCounts("PROCESSING_ERROR_REASON_TOO_RECENT_CLICK", entry.rows)
            : {}),
          ...(result === "PARTIAL_SUCCESS"
            ? errorCounts("PROCESSING_ERROR_REASON_CLICK_NOT_FOUND", 1)
            : {}),
          ...(result === "PROCESSING"
            ? {}
            : { eventsIngestionStatus: { recordCount: String(entry.rows) } }),
        },
      ],
    };
  }

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url ?? "/", "http://fake");
    const reply = ({ status, body }: { status: number; body: unknown }) => {
      res.writeHead(status, { "content-type": "application/json", "x-fake-datamanager": "1" });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const fault = faults.findIndex((f) => f.path === url.pathname);
    const planned = fault >= 0 ? faults.splice(fault, 1)[0]?.answer : undefined;

    let ingest: FakeIngest | undefined;
    if (url.pathname === "/v1/events:ingest") {
      const body = JSON.parse(raw || "{}") as FakeIngest["body"];
      ingest = { requestId: null, validateOnly: body.validateOnly === true, body };
      ingests.push(ingest);
    }
    if (planned === "hang") return void hanging.push(res);
    if (planned) return reply(planned);

    if (url.pathname === "/token") {
      const form = new URLSearchParams(raw);
      return form.get("refresh_token") === refreshToken
        ? reply({ status: 200, body: { access_token: accessToken, expires_in: 3599 } })
        : reply({ status: 400, body: { error: "invalid_grant" } });
    }
    if (req.headers.authorization !== `Bearer ${accessToken}`) {
      return reply({ status: 401, body: { error: { code: 401, status: "UNAUTHENTICATED" } } });
    }
    if (ingest) {
      const problems = violations(ingest.body);
      // Fast-fail: one bad record and nothing in the request is processed.
      if (problems.length > 0) return reply(invalid(problems));
      if (ingest.validateOnly) return reply({ status: 200, body: {} });
      const requestId = `FAKE-request-${++next}`;
      ingest.requestId = requestId;
      byRequest.set(requestId, {
        result: results.shift() ?? "SUCCESS",
        polled: 0,
        rows: ingest.body.events?.length ?? 0,
      });
      return reply({ status: 200, body: { requestId } });
    }
    if (url.pathname === "/v1/requestStatus:retrieve") {
      const requestId = url.searchParams.get("requestId") ?? "";
      polls.push(requestId);
      const entry = byRequest.get(requestId);
      if (!entry) {
        return reply({ status: 404, body: { error: { code: 404, status: "NOT_FOUND" } } });
      }
      entry.polled++;
      return reply({ status: 200, body: statusBody(entry) });
    }
    reply({ status: 404, body: { error: { code: 404, status: "NOT_FOUND" } } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    tokenUrl: `http://127.0.0.1:${port}/token`,
    accessToken,
    refreshToken,
    ingests,
    polls,
    /** Set what the next ingests end as. */
    willAnswer(...outcomes: FakeRequestResult[]) {
      results.push(...outcomes);
    },
    /** Answer the next request to `path` with `answer` instead of the fake's own logic. */
    failNext(path: string, answer: FakeGoogleAnswer) {
      faults.push({ path, answer });
    },
    async close() {
      for (const res of hanging) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
