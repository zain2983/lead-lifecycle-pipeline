import { decryptSecret, encryptSecret } from "@repo/crm-hubspot";
import { z } from "zod";
import { GoHighLevelError } from "./errors.ts";
import type { GoHighLevelTokenStore, TokenRefreshFailure } from "./token-store.ts";

/**
 * OAuth for a sub-account's Marketplace app install (docs/adr/0018-gohighlevel.md, decision 9).
 * https://marketplace.gohighlevel.com/docs/Authorization/OAuth2.0 and
 * …/docs/ghl/oauth/get-access-token (read 2026-12-01). Never run against HighLevel.
 *
 * - The access token (about 24 hours) is kept in memory, per location, and refreshed five minutes early.
 * - The refresh token is **single-use**: each refresh returns a new one and ends the old one. The new one is
 *   stored, encrypted, under the location's lock before the access token is used.
 * - Agency (`Company`) tokens are refused: deriving a location token from one isn't built.
 */
export const GOHIGHLEVEL_TOKEN_URL = "https://services.leadconnectorhq.com/oauth/token";
export const GOHIGHLEVEL_API_VERSION = "v3";
const SAFETY_MARGIN_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;

/** Associated data for a location's refresh token. Bump `v1` if the stored format changes. */
export const gohighlevelTokenAad = (locationId: string) =>
  `gohighlevel-refresh-token:v1:${locationId}`;

export interface OAuthOptions {
  clientId: string;
  clientSecret: string;
  tokenUrl?: string;
  /** TOKEN_ENCRYPTION_KEY, decoded (32 bytes). */
  encryptionKey: Uint8Array;
  store: GoHighLevelTokenStore;
  fetch?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
  /** One structured line per refresh or failure (no tokens). */
  log?: (event: Record<string, unknown>) => void;
}

const answerSchema = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  scope: z.string().optional(),
  userType: z.string().optional(),
  locationId: z.string().optional(),
  companyId: z.string().optional(),
});

type Failure = Omit<TokenRefreshFailure, "at">;

class TokenFailure extends GoHighLevelError {
  constructor(readonly failure: Failure) {
    const errorClass =
      failure.status === 429
        ? "rate_limited"
        : failure.kind === "unknown" || (failure.status ?? 0) >= 500
          ? "transient"
          : failure.kind === "rejected"
            ? "auth"
            : "unclassified";
    super(failure.message, errorClass, failure.status);
  }
}

async function requestToken(options: OAuthOptions, grant: Record<string, string>) {
  const send = options.fetch ?? fetch;
  let response: Response;
  let body: unknown;
  try {
    response = await send(options.tokenUrl ?? GOHIGHLEVEL_TOKEN_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
        version: GOHIGHLEVEL_API_VERSION,
      },
      body: new URLSearchParams({
        client_id: options.clientId,
        client_secret: options.clientSecret,
        user_type: "Location",
        ...grant,
      }).toString(),
      signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
    });
    body = await response.json().catch(() => undefined);
  } catch {
    // HighLevel may have spent the refresh token and issued a new one: nothing here can know.
    throw new TokenFailure({ kind: "unknown", message: "token request got no answer" });
  }
  if (!response.ok) {
    throw new TokenFailure({
      kind: "rejected",
      status: response.status,
      message: `token endpoint answered ${response.status}`,
    });
  }
  const parsed = answerSchema.safeParse(body);
  if (!parsed.success) {
    throw new TokenFailure({
      kind: "invalid_response",
      status: response.status,
      message: "token endpoint's answer has unexpected fields",
    });
  }
  return parsed.data;
}

const invalid = (message: string) => new TokenFailure({ kind: "invalid_response", message });
const scopesOf = (scope: string | undefined) => scope?.split(" ").filter(Boolean);

/** An install: exchange the authorization code (it lasts five minutes) and store the refresh token. */
export async function installGoHighLevel(
  options: OAuthOptions,
  input: { code: string; redirectUri: string; locationIds: readonly string[] },
): Promise<{ locationId: string; scopes: string[] }> {
  const at = options.now?.() ?? new Date();
  const answer = await requestToken(options, {
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
  });
  const { locationId } = answer;
  if (answer.userType !== "Location" || !locationId) {
    throw invalid("not a sub-account token: install the app on a sub-account");
  }
  if (!input.locationIds.includes(locationId)) {
    throw invalid("the install's location is not in GHL_LOCATION_IDS");
  }
  const scopes = scopesOf(answer.scope) ?? [];
  await options.store.save({
    locationId,
    companyId: answer.companyId ?? null,
    refreshToken: encryptSecret(
      answer.refresh_token,
      options.encryptionKey,
      gohighlevelTokenAad(locationId),
    ),
    scopes,
    accessTokenExpiresAt: new Date(at.getTime() + answer.expires_in * 1000),
  });
  return { locationId, scopes };
}

export interface GoHighLevelTokens {
  getAccessToken(locationId: string): Promise<string>;
  /** Forget a token HighLevel refused, if it is still the cached one. */
  invalidate(locationId: string, failedToken: string): void;
}

export function createGoHighLevelTokens(options: OAuthOptions): GoHighLevelTokens {
  const now = options.now ?? (() => new Date());
  const cache = new Map<string, { accessToken: string; refreshAt: number }>();
  const inflight = new Map<string, Promise<string>>();

  async function refresh(locationId: string): Promise<string> {
    const at = now();
    const aad = gohighlevelTokenAad(locationId);
    try {
      const answer = await options.store.withLock(locationId, async (stored, replace) => {
        if (!stored) {
          throw new GoHighLevelError("no GoHighLevel install stored for this location", "config");
        }
        const answer = await requestToken(options, {
          grant_type: "refresh_token",
          refresh_token: decryptSecret(stored.refreshToken, options.encryptionKey, aad),
        });
        if (answer.locationId !== undefined && answer.locationId !== locationId) {
          throw invalid("token endpoint answered for another location");
        }
        const scopes = scopesOf(answer.scope);
        await replace({
          at,
          accessTokenExpiresAt: new Date(at.getTime() + answer.expires_in * 1000),
          refreshToken: encryptSecret(answer.refresh_token, options.encryptionKey, aad),
          ...(scopes ? { scopes } : {}),
        });
        return answer;
      });
      const lifetime = answer.expires_in * 1000;
      cache.set(locationId, {
        accessToken: answer.access_token,
        refreshAt: at.getTime() + lifetime - Math.min(SAFETY_MARGIN_MS, lifetime / 2),
      });
      options.log?.({ msg: "gohighlevel token refreshed", locationId });
      return answer.access_token;
    } catch (error) {
      if (error instanceof TokenFailure) {
        options.log?.({ msg: "gohighlevel token refresh failed", locationId, ...error.failure });
        await options.store
          .recordFailure(locationId, { at, ...error.failure })
          // The refresh error is what the caller needs.
          .catch(() => {});
      }
      throw error;
    }
  }

  return {
    async getAccessToken(locationId) {
      const cached = cache.get(locationId);
      if (cached && now().getTime() < cached.refreshAt) return cached.accessToken;
      let flight = inflight.get(locationId);
      if (!flight) {
        flight = refresh(locationId).finally(() => inflight.delete(locationId));
        inflight.set(locationId, flight);
      }
      return flight;
    },
    invalidate(locationId, failedToken) {
      if (cache.get(locationId)?.accessToken === failedToken) cache.delete(locationId);
    },
  };
}
