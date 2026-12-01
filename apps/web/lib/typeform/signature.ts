import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * `Typeform-Signature: sha256=<base64 HMAC-SHA256 of the raw body, keyed with the webhook's secret>`
 * (https://www.typeform.com/developers/webhooks/secure-your-webhooks/).
 */
export const SIGNATURE_HEADER = "typeform-signature";

export const signTypeform = (rawBody: string | Buffer, secret: string) =>
  `sha256=${createHmac("sha256", secret).update(rawBody).digest("base64")}`;

export function verifyTypeform(
  rawBody: Buffer,
  signature: string | null,
  secret: string,
): { ok: true } | { ok: false; reason: "missing_signature" | "signature_mismatch" } {
  if (!signature) return { ok: false, reason: "missing_signature" };
  const expected = Buffer.from(signTypeform(rawBody, secret));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected)
    ? { ok: true }
    : { ok: false, reason: "signature_mismatch" };
}
