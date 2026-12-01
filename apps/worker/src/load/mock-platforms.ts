import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { errorText } from "@repo/core";
import { startFakeHubSpot } from "@repo/crm-hubspot/testing";
import { startFakeDataManager } from "@repo/dest-google-datamanager/testing";
import { startFakeMeta } from "@repo/dest-meta-capi/testing";
import { checkRequest, type Platform } from "./contracts.ts";
import {
  createFaultPlan,
  errorAnswer,
  type FaultRates,
  NO_FAULTS,
  RETRY_AFTER_SECONDS,
} from "./faults.ts";
import { createPace, type Pace } from "./pace.ts";

/**
 * Mock contract servers for HubSpot, Meta CAPI and Google Data Manager (PLAN Phase 14.1): one real HTTP
 * server per platform, which checks every request against its contract, injects faults at the set rates and
 * otherwise answers as the package's fake does. **Nothing they return is a platform response**: every answer
 * carries `x-mock-platform: 1`. They listen on 127.0.0.1 only.
 */
export const MOCK_SERVICE_KEY = "mock-hubspot-service-key";
export const MOCK_ACCESS_TOKEN = "mock-hubspot-access-token";
export const MOCK_META_DATASET = "100000000000001";
export const MOCK_META_TOKEN = "mock-meta-token";
export const MOCK_GOOGLE_REFRESH_TOKEN = "mock-google-refresh-token";
/** A request with this header (the load harness's own set-up and sales writes) gets no injected fault. */
export const HARNESS_HEADER = "x-mock-harness";
/** Longer than every client's time limit (15 s and 20 s), then the connection is dropped. */
export const HANG_MS = 30_000;

export interface MockStats {
  requests: Record<Platform, Record<string, number>>;
  faults: Record<Platform, Record<string, number>>;
  hubspotPace: Pace;
  violations: { platform: Platform; route: string; problem: string; count: number }[];
  /** Distinct event IDs the mock Meta and Google stored, and requests that repeated one. */
  meta: { storedEvents: number; repeatedEvents: number };
  google: { acceptedTransactions: number; repeatedTransactions: number };
}

export interface MockOptions {
  seed: number;
  faults?: FaultRates;
  hangMs?: number;
  /** What a 429's `Retry-After` asks. */
  retryAfterSeconds?: number;
}

export async function startMockPlatforms(options: MockOptions) {
  const plan = createFaultPlan(options.seed, options.faults ?? NO_FAULTS);
  const hangMs = options.hangMs ?? HANG_MS;
  const retryAfter = options.retryAfterSeconds ?? RETRY_AFTER_SECONDS;
  const pace = createPace();
  // The fakes' own rate limiters are off: limits come from the fault plan.
  const hubspot = await startFakeHubSpot({
    token: MOCK_SERVICE_KEY,
    acceptToken: (token) => token === MOCK_ACCESS_TOKEN,
    sourceIdFor: () => "5000001",
    rateLimit: { maxRequests: Number.MAX_SAFE_INTEGER, windowMs: 1 },
    now: () => new Date(),
  });
  const meta = await startFakeMeta({ datasetId: MOCK_META_DATASET, accessToken: MOCK_META_TOKEN });
  const google = await startFakeDataManager({ refreshToken: MOCK_GOOGLE_REFRESH_TOKEN });
  const upstream: Record<Platform, string> = {
    hubspot: hubspot.url,
    meta: meta.url,
    google: google.url,
  };

  const requests: MockStats["requests"] = { hubspot: {}, meta: {}, google: {} };
  const faults: MockStats["faults"] = { hubspot: {}, meta: {}, google: {} };
  const violations = new Map<string, MockStats["violations"][number]>();
  const transactions = new Set<string>();
  const repeats = { meta: 0, google: 0 };
  const metaSeen = new Set<string>();
  const hanging = new Set<NodeJS.Timeout>();
  const count = (tally: Record<string, number>, key: string) => {
    tally[key] = (tally[key] ?? 0) + 1;
  };

  /** The fakes keep every request for tests to read; a load run would only fill memory with them. */
  const forget = () => {
    hubspot.requests.length = 0;
    meta.requests.length = 0;
    google.ingests.length = 0;
    google.polls.length = 0;
  };

  async function handle(platform: Platform, req: IncomingMessage, res: ServerResponse) {
    if (platform === "hubspot" && !req.headers[HARNESS_HEADER]) pace.arrived();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url ?? "/", "http://mock");
    const method = req.method ?? "";
    const contentType = req.headers["content-type"] ?? "";
    const reply = (status: number, payload: string, headers: Record<string, string> = {}) => {
      res.writeHead(status, {
        "content-type": "application/json",
        "x-mock-platform": "1",
        ...headers,
      });
      res.end(payload);
    };

    const contract = checkRequest(platform, { method, url, contentType, body });
    count(requests[platform], contract.name);
    if (!contract.ok) {
      const key = `${platform}|${contract.name}|${contract.problem}`;
      const seen = violations.get(key);
      if (seen) seen.count++;
      else {
        violations.set(key, {
          platform,
          route: contract.name,
          problem: contract.problem,
          count: 1,
        });
      }
      const refused = errorAnswer(platform, "bad_data", `contract: ${contract.problem}`);
      return reply(refused.status, JSON.stringify(refused.body));
    }

    const tokenRoute = contract.name === "token";
    const fault = tokenRoute || req.headers[HARNESS_HEADER] ? null : plan.draw(platform);
    const forward = async () => {
      if (platform === "hubspot" && tokenRoute) {
        return {
          status: 200,
          text: JSON.stringify({
            token_type: "bearer",
            access_token: MOCK_ACCESS_TOKEN,
            expires_in: 1800,
          }),
        };
      }
      if (platform === "google" && contract.name === "ingest") {
        const ingest = contract.body as { validateOnly: boolean };
        const problem = ingest.validateOnly ? null : plan.processingProblem();
        if (problem) google.willAnswer(problem);
      }
      const answer = await fetch(`${upstream[platform]}${url.pathname}${url.search}`, {
        method,
        headers: {
          ...(contentType ? { "content-type": contentType } : {}),
          ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
        },
        ...(body ? { body } : {}),
      });
      const text = await answer.text();
      if (answer.ok) record(platform, contract.name, contract.body);
      forget();
      return { status: answer.status, text };
    };

    if (fault === "timeout") {
      count(faults[platform], fault);
      if (plan.applyBeforeTimeout(platform)) {
        count(faults[platform], "timeout_after_applying");
        await forward();
      }
      const timer = setTimeout(() => {
        hanging.delete(timer);
        res.destroy();
      }, hangMs);
      hanging.add(timer);
      return;
    }
    if (fault) {
      count(faults[platform], fault);
      const answer = errorAnswer(platform, fault, undefined, retryAfter);
      if (platform === "hubspot" && fault === "rate_limited") pace.asked(retryAfter * 1000);
      return reply(answer.status, JSON.stringify(answer.body), answer.headers);
    }
    const answer = await forward();
    reply(answer.status, answer.text);
  }

  /** Count what the platform would now hold, from requests it took. */
  function record(platform: Platform, name: string, body: unknown) {
    if (platform === "meta") {
      for (const e of (body as { data: { event_name: string; event_id: string }[] }).data) {
        const key = `${e.event_name}|${e.event_id}`;
        if (metaSeen.has(key)) repeats.meta++;
        metaSeen.add(key);
      }
    } else if (platform === "google" && name === "ingest") {
      const ingest = body as { validateOnly: boolean; events: { transactionId: string }[] };
      if (ingest.validateOnly) return;
      for (const { transactionId } of ingest.events) {
        if (transactions.has(transactionId)) repeats.google++;
        transactions.add(transactionId);
      }
    }
  }

  const stats = (): MockStats => ({
    requests,
    faults,
    hubspotPace: pace.measure(),
    violations: [...violations.values()],
    meta: { storedEvents: meta.stored.size, repeatedEvents: repeats.meta },
    google: { acceptedTransactions: transactions.size, repeatedTransactions: repeats.google },
  });

  const servers = await Promise.all(
    (["hubspot", "meta", "google"] as const).map(async (platform) => {
      const server = createServer((req, res) => {
        const path = req.url ?? "";
        // The harness's own controls.
        if (path === "/__mock/stats") {
          res.writeHead(200, { "content-type": "application/json" });
          return void res.end(JSON.stringify(stats()));
        }
        if (path === "/__mock/faults") {
          const chunks: Buffer[] = [];
          req.on("data", (chunk: Buffer) => chunks.push(chunk));
          return void req.on("end", () => {
            plan.set(JSON.parse(Buffer.concat(chunks).toString("utf8")) as FaultRates);
            res.writeHead(204).end();
          });
        }
        handle(platform, req, res).catch((error: unknown) => {
          console.error(`mock ${platform}: ${errorText(error)}`);
          res.destroy();
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      return { platform, server, url: `http://127.0.0.1:${port}` };
    }),
  );
  const urls = Object.fromEntries(servers.map((s) => [s.platform, s.url])) as Record<
    Platform,
    string
  >;

  return {
    urls,
    stats,
    setFaults: plan.set,
    async close() {
      for (const timer of hanging) clearTimeout(timer);
      for (const { server } of servers) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      await Promise.all([hubspot.close(), meta.close(), google.close()]);
    },
  };
}
