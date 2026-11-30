import { parseEncryptionKey } from "@repo/crm-hubspot";
import { webDb } from "../../../../../lib/db.ts";
import { routeEnv } from "../../../../../lib/env.ts";
import { guarded } from "../../../../../lib/guarded.ts";
import { completeHubSpotOAuth } from "../../../../../lib/hubspot/oauth.ts";
import { prismaTokenStore } from "../../../../../lib/hubspot/token-store.ts";
import { rateLimit } from "../../../../../lib/rate-limit.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return guarded("oauth callback", async () => {
    const loaded = routeEnv(["database", "hubspotOAuth"]);
    if (!loaded.ok) return loaded.response;
    const { env } = loaded;
    const limited = await rateLimit(webDb(env.DATABASE_URL).prisma, request, "oauth");
    if (limited) return limited;
    return completeHubSpotOAuth(request, {
      clientId: env.HUBSPOT_CLIENT_ID,
      clientSecret: env.HUBSPOT_CLIENT_SECRET,
      redirectUri: env.HUBSPOT_REDIRECT_URI,
      tokenUrl: env.HUBSPOT_OAUTH_TOKEN_URL,
      encryptionKey: parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY),
      store: prismaTokenStore(env.DATABASE_URL),
      knownPortalIds: env.HUBSPOT_KNOWN_PORTAL_IDS,
      // Not in the env groups: the stateless path of ADR 0006 works without it.
      passcode: process.env.ADMIN_PASSCODE,
    });
  });
}
