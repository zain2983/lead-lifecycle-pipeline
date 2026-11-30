import { secretMatches } from "../sim/secret.ts";

/**
 * The console pages that show ledger rows sit behind the admin passcode, as HTTP Basic auth: any user
 * name, the passcode as the password. `proxy.ts` asks for it, and each page checks again itself.
 */
export type AdminAccess = "ok" | "refused" | "not_configured";

export function adminAccess(
  authorization: string | null | undefined,
  passcode: string | undefined,
): AdminAccess {
  if (!passcode || passcode.length < 16) return "not_configured";
  const encoded = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(authorization ?? "")?.[1];
  if (!encoded) return "refused";
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const password = decoded.slice(decoded.indexOf(":") + 1);
  return decoded.includes(":") && secretMatches(password, passcode) ? "ok" : "refused";
}
