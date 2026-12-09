import {
  CLICK_PARAMS,
  cleanUrl,
  MAX_PARAM_LENGTH,
  MAX_URL_LENGTH,
  META_COOKIES,
  UTM_PARAMS,
  UUID_PATTERN,
} from "@repo/capture";
import { z } from "zod";
import { boundedBody } from "../bounded-body.ts";

/** What `/api/collect` and `/api/lead` share: bounded JSON, and the fields `@repo/capture` sends. */

export const MAX_BODY_BYTES = 32 * 1024;

/** A bounded JSON body. Requiring the content type makes a cross-origin page ask first (CORS preflight). */
export async function readJson(
  request: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; status: number; error: string }> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return { ok: false, status: 415, error: "content_type_must_be_json" };
  }
  // Counted as the bytes arrive, whatever Content-Length claims.
  const bytes = await boundedBody(request, MAX_BODY_BYTES);
  if (!bytes) return { ok: false, status: 413, error: "body_too_large" };
  const text = bytes.toString("utf8");
  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }
}

export const json = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** An optional string: empty counts as absent. */
export const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .optional()
    .transform((value) => (value?.trim() ? value : undefined));

const optionalUuid = z
  .string()
  .optional()
  .transform((value) => (value && UUID_PATTERN.test(value) ? value : undefined));

const consentValue = z
  .enum(["granted", "denied", "unspecified", ""])
  .optional()
  .transform((value) => value || "unspecified");

const attributionShape = Object.fromEntries(
  [...CLICK_PARAMS, ...UTM_PARAMS, "fbc", "fbp"].map((name) => [
    name,
    optionalText(MAX_PARAM_LENGTH),
  ]),
) as Record<
  (typeof CLICK_PARAMS)[number] | (typeof UTM_PARAMS)[number] | "fbc" | "fbp",
  ReturnType<typeof optionalText>
>;

export const captureShape = {
  ...attributionShape,
  session_id: optionalUuid,
  landing_url: optionalText(MAX_URL_LENGTH),
  page_url: optionalText(MAX_URL_LENGTH),
  consent_ad_storage: consentValue,
  consent_analytics_storage: consentValue,
  consent_ad_user_data: consentValue,
  consent_ad_personalization: consentValue,
  consent_gpc: z.enum(["true", "false", ""]).optional(),
  banner_version: optionalText(40),
};

const captureSchema = z.object(captureShape);
export type CaptureFields = z.infer<typeof captureSchema>;

/** The consent state to store. A `Sec-GPC: 1` header counts even when the page didn't report GPC. */
export function consentFrom(fields: CaptureFields, headers: Headers) {
  const header = headers.get("sec-gpc") === "1";
  const reported = fields.consent_gpc === "true";
  const gpc = reported || header;
  return {
    state: {
      adStorage: fields.consent_ad_storage,
      analyticsStorage: fields.consent_analytics_storage,
      adUserData: fields.consent_ad_user_data,
      // R4: GPC denies ad personalisation whatever the banner said.
      adPersonalization: gpc ? ("denied" as const) : fields.consent_ad_personalization,
      gpc,
      bannerVersion: fields.banner_version ?? null,
    },
    /** True when only the request header said so. */
    gpcFromHeaderOnly: header && !reported,
  };
}

/**
 * The fields as they may be kept when ad identifiers aren't allowed (`adIdentifiersAllowed`), whatever the
 * page sent: no click ID, no Meta cookie value, and no click parameter in a page address.
 */
export function withoutAdIdentifiers<T extends CaptureFields>(fields: T): T {
  const kept: T = {
    ...fields,
    landing_url: cleanUrl(fields.landing_url, { clickIds: false }),
    page_url: cleanUrl(fields.page_url, { clickIds: false }),
  };
  for (const name of [...CLICK_PARAMS, ...META_COOKIES]) delete kept[name];
  return kept;
}
