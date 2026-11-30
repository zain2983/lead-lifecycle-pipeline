import { webDb } from "../../../../../lib/db.ts";
import { routeEnv } from "../../../../../lib/env.ts";
import { guarded } from "../../../../../lib/guarded.ts";
import { startHubSpotOAuth } from "../../../../../lib/hubspot/oauth.ts";
import { rateLimit } from "../../../../../lib/rate-limit.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return guarded("oauth start", async () => {
    const loaded = routeEnv(["database", "hubspotOAuth", "consoleAdmin"]);
    if (!loaded.ok) return loaded.response;
    const { env } = loaded;
    const limited = await rateLimit(webDb(env.DATABASE_URL).prisma, request, "oauth");
    if (limited) return limited;
    return startHubSpotOAuth(request, {
      clientId: env.HUBSPOT_CLIENT_ID,
      redirectUri: env.HUBSPOT_REDIRECT_URI,
      passcode: env.ADMIN_PASSCODE,
    });
  });
}
