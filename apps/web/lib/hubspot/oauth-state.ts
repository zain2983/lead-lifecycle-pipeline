import { createHmac, randomBytes } from "node:crypto";
import { secretMatches } from "../sim/secret.ts";

/**
 * The OAuth `state`: `<nonce>.<expiry ms>.<HMAC-SHA256 under the admin passcode>`. The cookie comparison
 * alone proves only that one browser sent both values, and a caller can choose both. The signature proves
 * this deployment issued the state, which it does only to someone who gave the passcode.
 */
export const STATE_TTL_SECONDS = 10 * 60;

const mac = (payload: string, passcode: string) =>
  createHmac("sha256", passcode).update(`hs-oauth-state:v1:${payload}`).digest("base64url");

export function issueOAuthState(passcode: string, now: number = Date.now()): string {
  const payload = `${randomBytes(32).toString("base64url")}.${now + STATE_TTL_SECONDS * 1000}`;
  return `${payload}.${mac(payload, passcode)}`;
}

export function verifyOAuthState(
  state: string,
  passcode: string,
  now: number = Date.now(),
): boolean {
  const [nonce, expires, signature, ...rest] = state.split(".");
  if (!nonce || !expires || !signature || rest.length > 0) return false;
  return secretMatches(signature, mac(`${nonce}.${expires}`, passcode)) && now < Number(expires);
}
