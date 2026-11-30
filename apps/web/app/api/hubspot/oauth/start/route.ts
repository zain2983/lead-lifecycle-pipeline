import { routeEnv } from "../../../../../lib/env.ts";
import { startHubSpotOAuth } from "../../../../../lib/hubspot/oauth.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request): Response {
  const loaded = routeEnv(["hubspotOAuth", "consoleAdmin"]);
  if (!loaded.ok) return loaded.response;
  const { env } = loaded;
  return startHubSpotOAuth(request, {
    clientId: env.HUBSPOT_CLIENT_ID,
    redirectUri: env.HUBSPOT_REDIRECT_URI,
    passcode: env.ADMIN_PASSCODE,
  });
}
