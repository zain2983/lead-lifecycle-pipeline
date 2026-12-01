import { CLICK_PARAMS, HIDDEN_FIELDS, type HiddenField, META_COOKIES } from "./fields.ts";

/**
 * Hidden fields of an embedded Typeform (docs/adr/0020-typeform.md). The embed script reads
 * `data-tf-hidden="name=value,name=value"` when it builds its frame; the values reach the webhook as
 * `form_response.hidden`. Pure functions: the server imports the decoder.
 */

/** The attributes that make an element a Typeform embed. */
export const TYPEFORM_EMBED_TYPES = [
  "data-tf-widget",
  "data-tf-popup",
  "data-tf-slider",
  "data-tf-popover",
  "data-tf-sidetab",
  "data-tf-live",
] as const;

const OURS: ReadonlySet<string> = new Set(HIDDEN_FIELDS);
const ENCODED: Record<string, string> = { "%": "%25", ",": "%2C", "\\": "%5C" };
const DECODED: Record<string, string> = { "%25": "%", "%2C": ",", "%5C": "\\" };

/**
 * A comma separates the attribute's pairs, and the embed library unescapes only the first `\,` of a pair, so
 * a value's commas and backslashes travel percent-encoded and the server turns them back.
 */
export const encodeEmbedValue = (value: string) =>
  value.replace(/[%,\\]/g, (found) => ENCODED[found] ?? found);

export const decodeEmbedValue = (value: string) =>
  value.replace(/%(?:25|2C|5C)/g, (found) => DECODED[found] ?? found);

/**
 * What may leave for Typeform, another domain, in a frame's address. As with decorated links: ad identifiers
 * only with `ad_storage`, and without it a page address loses its query.
 */
export function embedValues(
  values: Partial<Record<HiddenField, string>>,
  adsGranted: boolean,
): Partial<Record<HiddenField, string>> {
  if (adsGranted) return values;
  const kept = { ...values };
  for (const name of [...CLICK_PARAMS, ...META_COOKIES]) delete kept[name];
  for (const name of ["landing_url", "page_url"] as const) {
    const url = kept[name];
    if (url) kept[name] = url.split("?")[0];
  }
  return kept;
}

/** The attribute's new text: the page owner's own pairs as they were, then ours. Empty values are left out. */
export function hiddenAttribute(
  existing: string | null,
  values: Partial<Record<HiddenField, string>>,
): string {
  const owners = (existing ?? "")
    .split(/(?<!\\),/)
    .filter((pair) => pair && !OURS.has(pair.split("=")[0]?.trim() ?? ""));
  const ours = HIDDEN_FIELDS.flatMap((name) => {
    const value = values[name];
    return value ? [`${name}=${encodeEmbedValue(value)}`] : [];
  });
  return [...owners, ...ours].join(",");
}
