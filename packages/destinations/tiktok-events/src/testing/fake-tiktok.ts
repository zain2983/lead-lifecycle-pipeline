import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * An in-process stand-in for the Events API, for tests only. **Nothing it returns is a TikTok response.** The
 * answer follows the documented shape (`code`, `message`, `request_id`, `data`) and the documented codes;
 * which requests TikTok refuses, its HTTP statuses and its texts are the fake's own. Every response carries
 * `x-fake-tiktok: 1` and a request ID starting `FAKE-`.
 */
export interface FakeTikTokEvent {
  event?: string;
  event_time?: number;
  event_id?: string;
  user?: Record<string, unknown>;
  page?: { url?: string };
  [key: string]: unknown;
}

export type FakeTikTokAnswer = { status: number; body: unknown } | "hang";

export async function startFakeTikTok(options: { pixelCode: string; accessToken: string }) {
  const requests: { path: string; testEventCode: unknown; data: FakeTikTokEvent[] }[] = [];
  /** First copy per pixel, event name and event ID, as documented for deduplication. */
  const stored = new Map<string, FakeTikTokEvent>();
  const faults: FakeTikTokAnswer[] = [];
  const hanging: ServerResponse[] = [];
  let sequence = 0;

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const path = req.url ?? "";
    let body: {
      event_source?: string;
      event_source_id?: string;
      test_event_code?: unknown;
      data?: FakeTikTokEvent[];
    } = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      // Answered below as an empty request.
    }
    const data = body.data ?? [];
    requests.push({ path, testEventCode: body.test_event_code, data });
    const reply = ({ status, body }: { status: number; body: unknown }) => {
      res.writeHead(status, { "content-type": "application/json", "x-fake-tiktok": "1" });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const answer = (code: number, message: string) =>
      reply({
        status: 200,
        body: { code, message, request_id: `FAKE-${++sequence}`, data: {} },
      });

    const fault = faults.shift();
    if (fault === "hang") return void hanging.push(res);
    if (fault) return reply(fault);
    if (req.headers["access-token"] !== options.accessToken) {
      return answer(40105, "Access token is incorrect (fake)");
    }
    if (req.method !== "POST" || path !== "/open_api/v1.3/event/track/") {
      return reply({ status: 404, body: "unknown path (fake)" });
    }
    if (body.event_source !== "web" || body.event_source_id !== options.pixelCode) {
      return answer(40001, "no permission for this event source (fake)");
    }
    const bad = data.find(
      (e) => !e.event || !e.event_id || !Number.isInteger(e.event_time) || !e.page?.url,
    );
    if (data.length === 0 || data.length > 1_000 || bad) {
      return answer(40002, "event, event_id, event_time and page.url are required (fake)");
    }
    for (const event of data) {
      const key = `${body.event_source_id}|${event.event}|${event.event_id}`;
      if (!stored.has(key)) stored.set(key, event);
    }
    answer(0, "OK");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    stored,
    /** Answer the next request with `answer` instead of the fake's own logic. */
    failNext(answer: FakeTikTokAnswer) {
      faults.push(answer);
    },
    async close() {
      for (const res of hanging) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
