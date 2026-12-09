import type { ClickParam, UtmParam } from "./fields.ts";
import { CLICK_PARAMS, MAX_PARAM_LENGTH, MAX_URL_LENGTH, UTM_PARAMS } from "./fields.ts";

/** What one visit's URLs said about where it came from. */
export type Attribution = Partial<Record<ClickParam | UtmParam | "landing_url", string>>;

/**
 * A URL reduced to origin, path and the click and campaign parameters: whatever else a query string carries
 * (an email address, a search term, a token) is neither stored nor sent. With `clickIds: false` the click
 * parameters go too, and only the campaign ones stay.
 */
export function cleanUrl(
  url: string | null | undefined,
  { clickIds = true }: { clickIds?: boolean } = {},
): string | undefined {
  if (!url || !URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  const kept = new URLSearchParams();
  for (const name of [...(clickIds ? CLICK_PARAMS : []), ...UTM_PARAMS]) {
    const value = parsed.searchParams.get(name);
    if (value && value.length <= MAX_PARAM_LENGTH) kept.set(name, value);
  }
  const query = kept.toString();
  const clean = `${parsed.origin}${parsed.pathname}${query ? `?${query}` : ""}`;
  return clean.length <= MAX_URL_LENGTH
    ? clean
    : `${parsed.origin}${parsed.pathname}`.slice(0, MAX_URL_LENGTH);
}

/** The click IDs and UTMs of one URL, exactly as written (after percent-decoding). Empty when it has none. */
export function readAttribution(url: string | null | undefined): Attribution {
  if (!url || !URL.canParse(url)) return {};
  const params = new URL(url).searchParams;
  const found: Attribution = {};
  for (const name of [...CLICK_PARAMS, ...UTM_PARAMS]) {
    const value = params.get(name);
    if (value && value.trim() !== "" && value.length <= MAX_PARAM_LENGTH) found[name] = value;
  }
  if (Object.keys(found).length > 0) {
    const landing = cleanUrl(url);
    if (landing) found.landing_url = landing;
  }
  return found;
}

const has = (a: Attribution, names: readonly (keyof Attribution)[]) => names.some((n) => a[n]);

/**
 * `newer` over `older`, a group at a time: a new ad click replaces every click ID (two clicks are never
 * mixed into one), and a new campaign replaces every UTM. A URL without them changes nothing.
 */
export function mergeAttribution(older: Attribution, newer: Attribution): Attribution {
  const merged: Attribution = { ...older };
  const newClick = has(newer, CLICK_PARAMS);
  const newCampaign = has(newer, UTM_PARAMS);
  if (newClick) for (const name of CLICK_PARAMS) delete merged[name];
  if (newCampaign) for (const name of UTM_PARAMS) delete merged[name];
  for (const name of [...CLICK_PARAMS, ...UTM_PARAMS]) {
    if (newer[name]) merged[name] = newer[name];
  }
  // The landing URL belongs to the latest click; a campaign-only URL sets it only if there was none.
  if (newer.landing_url && (newClick || !merged.landing_url))
    merged.landing_url = newer.landing_url;
  return merged;
}

/** A stored cookie value back to an attribution. Anything unexpected is ignored. */
export function parseStored(raw: string | null | undefined): Attribution {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const out: Attribution = {};
    for (const name of [...CLICK_PARAMS, ...UTM_PARAMS, "landing_url"] as const) {
      const found = value?.[name];
      const max = name === "landing_url" ? MAX_URL_LENGTH : MAX_PARAM_LENGTH;
      if (typeof found === "string" && found && found.length <= max) out[name] = found;
    }
    return out;
  } catch {
    return {};
  }
}
