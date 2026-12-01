import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findSecrets, isForbiddenFile } from "../src/secret-scan.ts";

const root = path.resolve(import.meta.dirname, "../../..");
// Every example is built from pieces, so this file passes the scan it tests.
const postgres = (password: string, host: string) =>
  `${["postgresql:/", "/app.user"].join("")}:${password}@${host}:5432/app`;

describe("findSecrets", () => {
  it.each([
    ["HubSpot key", ["pat", "na1", "0f9d1c2e-aaaa-bbbb-cccc-000000000000"].join("-")],
    ["Google API key", `AIza${"a1B2c".repeat(7)}`],
    ["Google OAuth secret or token", `GOCSPX-${"a1".repeat(14)}`],
    ["Meta access token", `EAA${"a1".repeat(40)}`],
    ["Sim API key", `sk-sim-${"a1".repeat(14)}`],
    ["private key", ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" ")],
    ["private key", ["-----BEGIN", "PRIVATE KEY-----"].join(" ")],
    ["Postgres URL with a password", postgres("hunter2", "aws-0-region.pooler.supabase.com")],
  ])("finds a %s, and reports the line without the value", (rule, secret) => {
    expect(findSecrets(`first\nvalue = "${secret}"`)).toEqual([{ line: 2, rule }]);
  });

  it("flags a local home path but not a CI runner's", () => {
    const local = ["/", "Users/someone/projects/repo/evals:"].join("");
    expect(findSecrets(`x\n${local}\n`).map((f) => f.rule)).toContain("local home path");
    expect(findSecrets("/home/runner/work/repo/repo/apps\n").map((f) => f.rule)).not.toContain(
      "local home path",
    );
  });

  it("skips a line marked as a fixture, and only that line", () => {
    const secret = postgres("hunter2", "pooler.supabase.com");
    expect(findSecrets(`"${secret}" // secrets-check: fake\n"${secret}"`)).toEqual([
      { line: 2, rule: "Postgres URL with a password" },
    ]);
  });

  it.each([
    postgres("app", "localhost"),
    postgres("<password>", "pooler.supabase.com"),
    postgres("$PASSWORD", "pooler.supabase.com"),
    postgres("hunter2", "db.example.com"),
    "postgresql://<user>:<password>@<pooler-host>:6543/postgres",
    "-----BEGIN CERTIFICATE-----",
  ])("allows %s", (text) => {
    expect(findSecrets(text)).toEqual([]);
  });
});

describe("files that hold secrets", () => {
  it("are never tracked; only the .example is", () => {
    expect(isForbiddenFile(".env")).toBe(true);
    expect(isForbiddenFile("infra/sim/.env.supabase")).toBe(true);
    expect(isForbiddenFile("certs/server.key")).toBe(true);
    expect(isForbiddenFile("infra/sim/.env.example")).toBe(false);
    expect(isForbiddenFile("packages/db/certs/supabase-root.crt")).toBe(false);
  });

  it.each([".env", ".env.supabase", ".env.production.local", "infra/sim/.env", "apps/web/.env"])(
    "%s is gitignored",
    (file) => {
      // Exits 1, and so throws, when the path isn't ignored.
      expect(() =>
        execFileSync("git", ["check-ignore", "-q", "--no-index", file], { cwd: root }),
      ).not.toThrow();
    },
  );
});
