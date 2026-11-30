import type { Attribution } from "./attribution.ts";
import { CLICK_PARAMS, SESSION_PARAM, UTM_PARAMS, UUID_PATTERN } from "./fields.ts";

/**
 * Link decoration: cookies don't cross domains, so a link to a linked domain (the booking page) carries the
 * click IDs, the UTMs and the session handle in its query. The caller decorates only with `ad_storage`
 * granted.
 */
export function isLinked(url: string, linkedHosts: readonly string[], pageUrl: string): boolean {
  if (!URL.canParse(url, pageUrl)) return false;
  const target = new URL(url, pageUrl);
  if (target.protocol !== "http:" && target.protocol !== "https:") return false;
  return target.host !== new URL(pageUrl).host && linkedHosts.includes(target.host);
}

export function decorateUrl(
  url: string,
  pageUrl: string,
  attribution: Attribution,
  sessionId: string | null,
): string {
  const target = new URL(url, pageUrl);
  for (const name of [...CLICK_PARAMS, ...UTM_PARAMS]) {
    const value = attribution[name];
    // A parameter the link already has wins.
    if (value && !target.searchParams.has(name)) target.searchParams.set(name, value);
  }
  if (sessionId) target.searchParams.set(SESSION_PARAM, sessionId);
  return target.toString();
}

/** The session handle a decorated link brought, if it is one. */
export function linkedSession(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const value = new URL(url).searchParams.get(SESSION_PARAM);
  return value && UUID_PATTERN.test(value) ? value : null;
}
