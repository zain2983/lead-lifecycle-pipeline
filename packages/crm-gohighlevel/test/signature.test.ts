import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  checkFreshness,
  MAX_AGE_MS,
  MAX_FUTURE_SKEW_MS,
  parsePublicKey,
  SignatureKeyError,
  verifySignature,
} from "../src/index.ts";
import { testKeyPair } from "../src/testing/index.ts";

const pair = testKeyPair();
const publicKey = parsePublicKey(pair.publicKeyPem);
const body = '{"type":"OpportunityStageUpdate","name":"café"}';
const check = (rawBody: string, signature: string | null) =>
  verifySignature({ rawBody: Buffer.from(rawBody), signature, publicKey });

describe("X-GHL-Signature", () => {
  it("accepts the signature of the exact bytes", () => {
    expect(check(body, pair.sign(body))).toEqual({ ok: true });
  });

  it("refuses a changed body, another key's signature, a missing and a malformed one", () => {
    expect(check(`${body} `, pair.sign(body))).toEqual({ ok: false, reason: "signature_mismatch" });
    expect(check(body, testKeyPair().sign(body))).toEqual({
      ok: false,
      reason: "signature_mismatch",
    });
    expect(check(body, null)).toEqual({ ok: false, reason: "missing_signature" });
    expect(check(body, "N/A")).toEqual({ ok: false, reason: "malformed_signature" });
  });

  it("reads a one-line PEM with literal newlines", () => {
    const oneLine = pair.publicKeyPem.trim().replaceAll("\n", "\\n");
    expect(parsePublicKey(oneLine).asymmetricKeyType).toBe("ed25519");
  });

  it("refuses a key that isn't an Ed25519 public key", () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = (key: typeof rsa.publicKey) =>
      key.export({ type: "spki", format: "pem" }).toString();
    expect(() => parsePublicKey(pem(rsa.publicKey))).toThrow(SignatureKeyError);
    const secret = generateKeyPairSync("ed25519").privateKey;
    const privatePem = secret.export({ type: "pkcs8", format: "pem" }).toString();
    expect(() => parsePublicKey(privatePem)).toThrow(SignatureKeyError);
    expect(() => parsePublicKey("-----BEGIN PUBLIC KEY-----\nnope")).toThrow(SignatureKeyError);
  });
});

describe("freshness", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const at = (offset: number) => checkFreshness(new Date(now + offset), now);

  it("takes a body inside the window and refuses one outside it", () => {
    expect(at(0)).toEqual({ ok: true });
    expect(at(-MAX_AGE_MS)).toEqual({ ok: true });
    expect(at(-MAX_AGE_MS - 1)).toEqual({ ok: false, reason: "stale" });
    expect(at(MAX_FUTURE_SKEW_MS)).toEqual({ ok: true });
    expect(at(MAX_FUTURE_SKEW_MS + 1)).toEqual({ ok: false, reason: "from_the_future" });
  });
});
