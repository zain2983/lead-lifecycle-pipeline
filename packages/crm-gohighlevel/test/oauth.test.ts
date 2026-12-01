import { randomBytes } from "node:crypto";
import { decryptSecret } from "@repo/crm-hubspot";
import { describe, expect, it } from "vitest";
import {
  createGoHighLevelTokens,
  gohighlevelTokenAad,
  installGoHighLevel,
  type OAuthOptions,
} from "../src/index.ts";
import { memoryTokenStore } from "../src/testing/index.ts";

/** A token endpoint with the documented rotation: a refresh token works once. */
function tokenEndpoint(userType = "Location") {
  let issued = 0;
  const live = new Set<string>(["the-code"]);
  const requests: Record<string, string>[] = [];
  const respond: typeof fetch = async (_url, init) => {
    const form = Object.fromEntries(new URLSearchParams(String(init?.body)));
    requests.push(form);
    const spent = form.grant_type === "refresh_token" ? form.refresh_token : form.code;
    if (!spent || !live.delete(spent)) {
      return Response.json({ message: "Invalid grant: refresh token is invalid" }, { status: 400 });
    }
    issued++;
    live.add(`refresh-${issued}`);
    return Response.json({
      access_token: `access-${issued}`,
      refresh_token: `refresh-${issued}`,
      expires_in: 86_399,
      scope: "contacts.readonly opportunities.readonly",
      userType,
      locationId: "loc",
      companyId: "company",
    });
  };
  return { respond, requests };
}

function world(userType?: string) {
  const endpoint = tokenEndpoint(userType);
  const memory = memoryTokenStore();
  let clock = Date.parse("2026-11-30T12:00:00Z");
  const logged: unknown[] = [];
  const options: OAuthOptions = {
    clientId: "client",
    clientSecret: "client-secret",
    encryptionKey: randomBytes(32),
    store: memory.store,
    fetch: endpoint.respond,
    now: () => new Date(clock),
    log: (line) => void logged.push(line),
  };
  const install = () =>
    installGoHighLevel(options, {
      code: "the-code",
      redirectUri: "https://example.com/cb",
      locationIds: ["loc"],
    });
  const stored = () => {
    const token = memory.tokens.get("loc");
    return (
      token && decryptSecret(token.refreshToken, options.encryptionKey, gohighlevelTokenAad("loc"))
    );
  };
  return {
    ...memory,
    endpoint,
    options,
    install,
    stored,
    logged,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("OAuth", () => {
  it("stores the refresh token encrypted at install", async () => {
    const w = world();
    expect(await w.install()).toEqual({
      locationId: "loc",
      scopes: ["contacts.readonly", "opportunities.readonly"],
    });
    expect(w.stored()).toBe("refresh-1");
    const token = w.tokens.get("loc");
    expect(Buffer.from(token?.refreshToken.ciphertext ?? []).toString()).not.toContain("refresh-1");
    expect(w.endpoint.requests[0]).toMatchObject({
      grant_type: "authorization_code",
      user_type: "Location",
    });
  });

  it("refuses an agency token and a location that isn't listed", async () => {
    await expect(world("Company").install()).rejects.toThrow(/sub-account/);
    const w = world();
    await expect(
      installGoHighLevel(w.options, { code: "the-code", redirectUri: "x", locationIds: ["other"] }),
    ).rejects.toThrow(/GHL_LOCATION_IDS/);
    expect(w.tokens.size).toBe(0);
  });

  it("refreshes once for concurrent callers, stores the new token, and caches until near expiry", async () => {
    const w = world();
    await w.install();
    const tokens = createGoHighLevelTokens(w.options);
    const got = await Promise.all([tokens.getAccessToken("loc"), tokens.getAccessToken("loc")]);
    expect(got).toEqual(["access-2", "access-2"]);
    expect(w.stored()).toBe("refresh-2");
    w.advance(23 * 60 * 60_000);
    expect(await tokens.getAccessToken("loc")).toBe("access-2");
    w.advance(60 * 60_000);
    expect(await tokens.getAccessToken("loc")).toBe("access-3");
    expect(w.stored()).toBe("refresh-3");
  });

  it("lets a second process spend the successor, never the same token twice", async () => {
    const w = world();
    await w.install();
    const one = createGoHighLevelTokens(w.options);
    const two = createGoHighLevelTokens(w.options);
    await Promise.all([one.getAccessToken("loc"), two.getAccessToken("loc")]);
    expect(w.endpoint.requests.slice(1).map((r) => r.refresh_token)).toEqual([
      "refresh-1",
      "refresh-2",
    ]);
    expect(w.failures).toEqual([]);
  });

  it("records a refusal and a silence without any token, and keeps the stored one", async () => {
    const w = world();
    await w.install();
    const down = createGoHighLevelTokens({
      ...w.options,
      fetch: async () => Response.json({}, { status: 400 }),
    });
    await expect(down.getAccessToken("loc")).rejects.toMatchObject({ errorClass: "auth" });
    const silent = createGoHighLevelTokens({
      ...w.options,
      fetch: async () => {
        throw new Error("socket hang up");
      },
    });
    await expect(silent.getAccessToken("loc")).rejects.toMatchObject({ errorClass: "transient" });
    expect(w.failures.map((f) => f.kind)).toEqual(["rejected", "unknown"]);
    expect(w.stored()).toBe("refresh-1");
    expect(JSON.stringify([w.failures, w.logged])).not.toMatch(/refresh-1|access-|client-secret/);
  });

  it("says when there is no install", async () => {
    const tokens = createGoHighLevelTokens(world().options);
    await expect(tokens.getAccessToken("loc")).rejects.toMatchObject({ errorClass: "config" });
  });
});
