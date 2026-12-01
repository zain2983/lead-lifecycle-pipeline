import { type Env, loadEnv } from "@repo/core";
import { HubSpotTokenManager, parseEncryptionKey, prismaOAuthTokenStore } from "@repo/crm-hubspot";
import type { PrismaClient } from "@repo/db";
import { type HubSpotForm, INLINE_UPSERT_MS } from "./submit.ts";
import { isDummySecret, type TurnstileVerifier, turnstileVerifier } from "./turnstile.ts";

/** The production wiring of `/api/lead` from the environment. */

/** Null when the form must refuse everything: no secret, or a dummy secret on Vercel production. */
export function verifierFromEnv(
  env: Env<"leadForm">,
  vercelEnv: string | undefined = process.env.VERCEL_ENV,
): TurnstileVerifier | null {
  const secret = env.TURNSTILE_SECRET_KEY;
  if (!secret || (vercelEnv === "production" && isDummySecret(secret))) return null;
  return turnstileVerifier(secret);
}

let tokens: HubSpotTokenManager | undefined;

export function hubspotFormFromEnv(
  env: Env<"leadForm">,
  prisma: PrismaClient,
  log: (event: Record<string, unknown>) => void,
): HubSpotForm | undefined {
  const portalId = env.HUBSPOT_FORM_PORTAL_ID;
  if (portalId === undefined) return undefined;
  let app: Env<"hubspotTokenRefresh" | "hubspotApi">;
  try {
    app = loadEnv(["hubspotTokenRefresh", "hubspotApi"]);
  } catch {
    // The lead is stored and its job waits for a process that has the credentials.
    log({ msg: "HubSpot app credentials are not set: upserts are queued" });
    return { portalId };
  }
  tokens ??= new HubSpotTokenManager({
    clientId: app.HUBSPOT_CLIENT_ID,
    clientSecret: app.HUBSPOT_CLIENT_SECRET,
    tokenUrl: app.HUBSPOT_OAUTH_TOKEN_URL,
    encryptionKey: parseEncryptionKey(app.TOKEN_ENCRYPTION_KEY),
    rateLimit: app.HUBSPOT_RATE_LIMIT,
    store: prismaOAuthTokenStore(prisma),
    log,
  });
  const manager = tokens;
  return {
    portalId,
    clientFor: (portal, signal) =>
      manager.clientFor(portal, {
        baseUrl: app.HUBSPOT_API_BASE_URL,
        timeoutMs: INLINE_UPSERT_MS,
        maxRetries: 0,
        signal,
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
          }),
      }),
  };
}
