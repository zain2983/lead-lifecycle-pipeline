import { randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as decideApproval } from "../app/api/console/approvals/[id]/route.ts";
import { POST as decideCorrection } from "../app/api/console/corrections/[id]/route.ts";

// The two routes that write a person's decision, through the route handlers and a real Postgres: nothing
// without the passcode, and closed when none is configured. The signed routes are in signatures.test.ts, the
// OAuth install in hubspot-oauth.test.ts.
const passcode = "test-admin-passcode-00000000";

let prisma: PrismaClient;
let batchId: string;
beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  const batch = await prisma.correctionBatch.create({
    data: { destination: "google", path: "ui_file", ruleVersion: "admin-writes-test" },
  });
  batchId = batch.id;
});
afterAll(async () => {
  await prisma.correctionBatch.delete({ where: { id: batchId } });
  await prisma.$disconnect();
});
beforeEach(() => {
  vi.stubEnv("ADMIN_PASSCODE", passcode);
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const request = (fields: Record<string, string>) =>
  new Request("http://localhost:3100/api/console", {
    method: "POST",
    body: new URLSearchParams({
      decision: "approve",
      approver: "a person",
      fingerprint: "0".repeat(64),
      ...fields,
    }),
  });

describe.each([
  ["approvals", decideApproval],
  ["corrections", decideCorrection],
])("POST /api/console/%s/{id}", (_name, route) => {
  const call = (fields: Record<string, string>, id: string = randomUUID()) =>
    route(request(fields), { params: Promise.resolve({ id }) });

  it.each(["", "short"])("is a 503 when the passcode is %j", async (value) => {
    vi.stubEnv("ADMIN_PASSCODE", value);
    expect((await call({ passcode: value || "x" })).status).toBe(503);
  });

  const wrong: Record<string, string>[] = [{}, { passcode: "wrong-passcode-000000000" }];
  it.each(wrong)("refuses %o and writes nothing", async (fields) => {
    const response = await call(fields, batchId);
    expect(response.headers.get("location")).toMatch(/result=(invalid|wrong_passcode)$/);
    expect(await prisma.correctionBatch.findUnique({ where: { id: batchId } })).toMatchObject({
      decision: null,
      approver: null,
    });
  });
});
