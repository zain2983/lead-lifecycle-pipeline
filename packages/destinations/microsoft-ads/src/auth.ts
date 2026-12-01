import { type ErrorClass, retryAfterMs } from "@repo/core";

/**
 * OAuth access tokens from a refresh token, through the Microsoft identity platform. The token is cached until
 * shortly before it expires. Nothing here is ever logged. A replacement refresh token in an answer is not
 * stored (ADR 0016).
 * https://learn.microsoft.com/en-us/advertising/guides/authentication-oauth-get-tokens?view=bingads-13
 */
export const MICROSOFT_TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
export const MICROSOFT_ADS_SCOPE = "https://ads.microsoft.com/msads.manage offline_access";

export interface MicrosoftOAuthConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  tokenUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

export class MicrosoftAuthError extends Error {
  override name = "MicrosoftAuthError";
  constructor(
    message: string,
    /** `transient` or `rate_limited` where trying again can work; `auth` where Microsoft refused. */
    readonly errorClass: ErrorClass = "auth",
    /** From the token endpoint's `Retry-After`. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface MicrosoftTokenSource {
  get(): Promise<string>;
  /** Drop the cached token (after it was refused). */
  invalidate(): void;
}

export function microsoftTokenSource(config: MicrosoftOAuthConfig): MicrosoftTokenSource {
  const send = config.fetch ?? fetch;
  const now = config.now ?? Date.now;
  let cached: { token: string; expiresAt: number } | undefined;
  return {
    invalidate() {
      cached = undefined;
    },
    async get() {
      if (cached && now() < cached.expiresAt) return cached.token;
      let status: number;
      let wait: number | undefined;
      let body: { access_token?: unknown; expires_in?: unknown; error?: unknown };
      try {
        const answer = await send(config.tokenUrl ?? MICROSOFT_TOKEN_URL, {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: config.clientId,
            client_secret: config.clientSecret,
            refresh_token: config.refreshToken,
            scope: MICROSOFT_ADS_SCOPE,
          }),
          signal: AbortSignal.timeout(config.timeoutMs ?? 10_000),
        });
        status = answer.status;
        wait = retryAfterMs(answer.headers.get("retry-after"), now());
        body = (await answer.json()) as typeof body;
      } catch {
        throw new MicrosoftAuthError("token refresh got no readable answer", "transient");
      }
      if (status !== 200 || typeof body.access_token !== "string") {
        // The error code only (e.g. invalid_grant): never the body, which could hold a credential.
        const code = typeof body.error === "string" ? body.error : "unknown_error";
        const errorClass = status === 429 ? "rate_limited" : status >= 500 ? "transient" : "auth";
        throw new MicrosoftAuthError(
          `token refresh refused: HTTP ${status} ${code}`,
          errorClass,
          wait,
        );
      }
      const lifetime = typeof body.expires_in === "number" ? body.expires_in : 3600;
      cached = { token: body.access_token, expiresAt: now() + Math.max(0, lifetime - 120) * 1000 };
      return cached.token;
    },
  };
}
