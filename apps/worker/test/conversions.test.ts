import { loadEnv } from "@repo/core";
import { createPrismaClient } from "@repo/db";
import type { PgBoss } from "@repo/queue";
import { describe, expect, it } from "vitest";
import { conversionHandlersFromEnv } from "../src/conversions.ts";

const logged: Record<string, unknown>[] = [];
const wiring = (source: Record<string, string>) =>
  conversionHandlersFromEnv({
    prisma: createPrismaClient(loadEnv(["database"]).DATABASE_URL),
    boss: () => ({}) as PgBoss,
    log: (line) => void logged.push(line),
    source,
  });

describe("conversion wiring", () => {
  it("consumes nothing without the HubSpot app's credentials, and says so", () => {
    expect(wiring({})).toEqual({});
    expect(logged.at(-1)?.msg).toContain("not consumed");
  });

  it("consumes every conversion queue, and says what each destination has", () => {
    const handlers = wiring({
      HUBSPOT_CLIENT_ID: "id",
      HUBSPOT_CLIENT_SECRET: "secret",
      TOKEN_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
      META_DATASET_ID: "",
    });
    expect(Object.keys(handlers)).toEqual([
      "conversion-record",
      "conversion-google",
      "conversion-meta",
      "conversion-microsoft",
      "conversion-tiktok",
    ]);
    expect(logged.at(-1)).toMatchObject({
      google: "waiting for credentials",
      meta: "waiting for credentials",
      microsoft: "off",
      tiktok: "off",
    });
  });
});

describe("Salesforce wiring", () => {
  const app = {
    HUBSPOT_CLIENT_ID: "id",
    HUBSPOT_CLIENT_SECRET: "secret",
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  };

  it("refuses to start with an org and no integration user", () => {
    expect(() => wiring({ ...app, SALESFORCE_ORG_ID: "00D000000000000AAA" })).toThrow(
      "integration user",
    );
  });
});
