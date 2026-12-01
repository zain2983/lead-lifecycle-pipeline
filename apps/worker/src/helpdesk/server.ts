import { createServer } from "node:http";
import { createSimClient } from "@repo/agent-runtime";
import { loadEnv, logLine } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";
import { startAgentRunSync } from "../approvals.ts";
import { createHelpdesk } from "./helpdesk.ts";

/**
 * `pnpm --filter @repo/worker helpdesk`: the fake helpdesk on 127.0.0.1. Sim, in Docker, reaches it as
 * host.docker.internal. It also runs the approval sync for its own tickets, so a decision made in the console
 * is resumed (and a lost notification recovered) without the full worker.
 */

loadRootEnvFile();
const env = loadEnv(["database", "sim", "helpdesk", "simApprovals", "consoleAdmin"]);
const log = (event: Record<string, unknown>) => console.info(logLine(event));
const prisma = createPrismaClient(env.DATABASE_URL);
const sim = createSimClient({
  baseUrl: env.SIM_BASE_URL,
  apiKey: env.SIM_API_KEY,
  timeoutMs: 60_000,
});
const helpdesk = createHelpdesk({
  prisma,
  sim,
  workflowId: env.SIM_TICKET_WORKFLOW_ID,
  version: env.SIM_TICKET_WORKFLOW_VERSION,
  token: env.HELPDESK_TOKEN,
  approvalSecret: env.SIM_APPROVAL_SECRET,
  passcode: env.ADMIN_PASSCODE,
  log,
});

const server = createServer(async (incoming, outgoing) => {
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of incoming) {
      size += chunk.length;
      if (size > 64 * 1024) {
        outgoing.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (typeof value === "string") headers.set(name, value);
    }
    const method = incoming.method ?? "GET";
    const response = await helpdesk.handle(
      new Request(new URL(incoming.url ?? "/", "http://helpdesk.local"), {
        method,
        headers,
        ...(method === "GET" || method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
      }),
    );
    log({ msg: "request", method, path: incoming.url, status: response.status });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(await response.text());
  } catch (error) {
    log({ msg: "request failed", error: error instanceof Error ? error.message : "unknown" });
    outgoing.writeHead(500).end();
  }
});
server.listen(env.HELPDESK_PORT, "127.0.0.1", () =>
  log({ msg: "fake helpdesk listening", port: env.HELPDESK_PORT }),
);
const sync = startAgentRunSync({
  prisma,
  sim,
  log,
  only: { subjectType: "ticket", workflowId: env.SIM_TICKET_WORKFLOW_ID },
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    void sync.stop().then(() => prisma.$disconnect());
  });
}
