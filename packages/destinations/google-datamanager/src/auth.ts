import { type ErrorClass, retryAfterMs } from "@repo/core";
/**
 * OAuth access tokens from a refresh token (scope `https://www.googleapis.com/auth/datamanager`). The token
 * is cached until shortly before it expires. Nothing here is ever logged.
 */
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  tokenUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

export class GoogleAuthError extends Error {
  override name = "GoogleAuthError";
  constructor(
    message: string,
    /** `transient` or `rate_limited` where trying again can work; `auth` where Google refused. */
    readonly errorClass: ErrorClass = "auth",
    /** From the token endpoint's `Retry-After`. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface AccessTokenSource {
  get(): Promise<string>;
  /** Drop the cached token (after a 401). */
  invalidate(): void;
}

export function refreshTokenSource(config: GoogleOAuthConfig): AccessTokenSource {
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
        const answer = await send(config.tokenUrl ?? GOOGLE_TOKEN_URL, {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: config.clientId,
            client_secret: config.clientSecret,
            refresh_token: config.refreshToken,
          }),
          signal: AbortSignal.timeout(config.timeoutMs ?? 10_000),
        });
        status = answer.status;
        wait = retryAfterMs(answer.headers.get("retry-after"), now());
        body = (await answer.json()) as typeof body;
      } catch {
        throw new GoogleAuthError("token refresh got no readable answer", "transient");
      }
      if (status !== 200 || typeof body.access_token !== "string") {
        // The error code only (e.g. invalid_grant): never the body, which could hold a credential.
        const code = typeof body.error === "string" ? body.error : "unknown_error";
        const errorClass = status === 429 ? "rate_limited" : status >= 500 ? "transient" : "auth";
        throw new GoogleAuthError(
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
