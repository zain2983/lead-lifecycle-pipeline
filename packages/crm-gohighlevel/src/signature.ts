import { createPublicKey, type KeyObject, verify } from "node:crypto";

/**
 * HighLevel webhook signatures.
 * https://marketplace.gohighlevel.com/docs/webhook/WebhookIntegrationGuide (read 2026-12-01)
 *
 *   X-GHL-Signature = base64(Ed25519 signature of the raw body)
 *
 * checked with the one public key HighLevel publishes there. The legacy `X-WH-Signature` (RSA) was due to be
 * removed on 1 September 2026 and is not accepted. The signature covers the body only: the time and ID used
 * against replays are the body's own `timestamp` and `webhookId`.
 *
 * One key signs the webhooks of every app, so a valid signature says HighLevel sent the body to someone.
 * Whose it is comes from the body (`locationId`, checked by the receiver).
 */
export const SIGNATURE_HEADER = "x-ghl-signature";

/** Ours: HighLevel documents no replay window. A retry of the same body must still fit inside it. */
export const MAX_AGE_MS = 24 * 60 * 60_000;
export const MAX_FUTURE_SKEW_MS = 5 * 60_000;

const ED25519_SIGNATURE_BYTES = 64;

export class SignatureKeyError extends Error {
  override name = "SignatureKeyError";
}

/** A PEM public key, as published (a literal `\n` in an environment value counts as a newline). */
export function parsePublicKey(pem: string): KeyObject {
  const text = pem.replaceAll("\\n", "\n").trim();
  // `createPublicKey` would also derive one from a private key, which has no business here.
  if (!text.startsWith("-----BEGIN PUBLIC KEY-----")) {
    throw new SignatureKeyError("the webhook key must be a PEM public key");
  }
  let key: KeyObject;
  try {
    key = createPublicKey(text);
  } catch (cause) {
    throw new SignatureKeyError("the webhook public key can't be read", { cause });
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new SignatureKeyError("the webhook public key must be an Ed25519 key");
  }
  return key;
}

export type SignatureCheck =
  | { ok: true }
  | { ok: false; reason: "missing_signature" | "malformed_signature" | "signature_mismatch" };

export function verifySignature(input: {
  /** The bytes exactly as received. */
  rawBody: Uint8Array;
  signature: string | null;
  publicKey: KeyObject;
}): SignatureCheck {
  const header = input.signature?.trim();
  if (!header) return { ok: false, reason: "missing_signature" };
  const signature = Buffer.from(header, "base64");
  if (signature.length !== ED25519_SIGNATURE_BYTES) {
    return { ok: false, reason: "malformed_signature" };
  }
  return verify(null, input.rawBody, input.publicKey, signature)
    ? { ok: true }
    : { ok: false, reason: "signature_mismatch" };
}

export type FreshnessCheck = { ok: true } | { ok: false; reason: "stale" | "from_the_future" };

/** Whether a verified body's `timestamp` is recent enough to be taken. */
export function checkFreshness(timestamp: Date, now: number = Date.now()): FreshnessCheck {
  const age = now - timestamp.getTime();
  if (age > MAX_AGE_MS) return { ok: false, reason: "stale" };
  if (age < -MAX_FUTURE_SKEW_MS) return { ok: false, reason: "from_the_future" };
  return { ok: true };
}
