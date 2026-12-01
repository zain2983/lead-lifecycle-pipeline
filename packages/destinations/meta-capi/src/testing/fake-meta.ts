import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * An in-process stand-in for the Conversions API's events edge, for tests only. **Nothing it returns is a
 * Meta response.** Success follows the documented shape (`events_received`, `messages`, `fbtrace_id`) and
 * errors the Graph API error object (`message`, `type`, `code`, `error_subcode`, `fbtrace_id`). Which
 * requests Meta refuses, and its codes' sub-values and texts, are its own: the checks here are the
 * documented requirements, and the code under test must not depend on the wording. Every response carries
 * `x-fake-meta: 1` and a trace ID starting `FAKE-`.
 */
export interface FakeMetaEvent {
  event_name?: string;
  event_time?: number;
  event_id?: string;
  action_source?: string;
  event_source_url?: string;
  user_data?: Record<string, unknown>;
  [key: string]: unknown;
}

export type FakeMetaAnswer =
  | { status: number; body: unknown; headers?: Record<string, string> }
  | "hang";

export async function startFakeMeta(options: {
  datasetId: string;
  accessToken: string;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  const requests: { path: string; testEventCode: string | null; data: FakeMetaEvent[] }[] = [];
  /** First copy per `event_name` + `event_id`, as Meta documents for deduplication. */
  const stored = new Map<string, FakeMetaEvent>();
  const faults: FakeMetaAnswer[] = [];
  const hanging: ServerResponse[] = [];
  let trace = 0;

  const invalid = (detail: string) => ({
    status: 400,
    body: {
      error: {
        message: "Invalid parameter",
        type: "OAuthException",
        code: 100,
        error_subcode: 2804000,
        is_transient: false,
        error_user_title: "Invalid parameter (fake)",
        error_user_msg: detail,
        fbtrace_id: `FAKE-${++trace}`,
      },
    },
  });

  function problem(event: FakeMetaEvent): string | null {
    if (!event.event_name) return "event_name is required";
    if (!event.action_source) return "action_source is required";
    if (!Number.isInteger(event.event_time)) return "event_time is required";
    if ((event.event_time as number) < now().getTime() / 1000 - 7 * 86_400) {
      return "event_time is more than 7 days old";
    }
    const user = event.user_data;
    if (!user || Object.keys(user).length === 0) return "user_data is required";
    if ("lead_id" in user && !/^\d{15,17}$/.test(String(user.lead_id))) {
      return "lead_id is not a valid Meta lead ID";
    }
    if (event.action_source === "website") {
      if (!user.client_user_agent) return "client_user_agent is required for website events";
      if (!event.event_source_url) return "event_source_url is required for website events";
    }
    return null;
  }

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    const path = req.url ?? "";
    let data: FakeMetaEvent[] = [];
    try {
      data = JSON.parse(form.get("data") ?? "[]") as FakeMetaEvent[];
    } catch {
      // Answered below as an empty request.
    }
    requests.push({ path, testEventCode: form.get("test_event_code"), data });
    const reply = (answer: Exclude<FakeMetaAnswer, "hang">) => {
      const { status, body, headers } = answer;
      res.writeHead(status, {
        "content-type": "application/json",
        "x-fake-meta": "1",
        ...headers,
      });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };

    const fault = faults.shift();
    if (fault === "hang") return void hanging.push(res);
    if (fault) return reply(fault);
    if (form.get("access_token") !== options.accessToken) {
      return reply({
        status: 401,
        body: {
          error: {
            message: "Invalid OAuth access token (fake)",
            type: "OAuthException",
            code: 190,
            fbtrace_id: `FAKE-${++trace}`,
          },
        },
      });
    }
    if (req.method !== "POST" || path !== `/v27.0/${options.datasetId}/events`) {
      return reply(invalid(`unknown path ${path}`));
    }
    if (data.length === 0 || data.length > 1_000) return reply(invalid("data must hold 1 to 1000"));
    const problems = data.map(problem);
    // Documented: an invalid event makes the request fail, but valid ones with an event_id are kept.
    data.forEach((event, i) => {
      const key = `${event.event_name}|${event.event_id}`;
      if (!problems[i] && !stored.has(key)) stored.set(key, event);
    });
    const first = problems.find(Boolean);
    if (first) return reply(invalid(first));
    reply({
      status: 200,
      body: { events_received: data.length, messages: [], fbtrace_id: `FAKE-${++trace}` },
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    stored,
    /** Answer the next request with `answer` instead of the fake's own logic. */
    failNext(answer: FakeMetaAnswer) {
      faults.push(answer);
    },
    async close() {
      for (const res of hanging) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
