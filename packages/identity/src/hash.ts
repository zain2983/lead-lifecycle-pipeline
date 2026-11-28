import { createHash } from "node:crypto";
import {
  DESTINATIONS,
  type Destination,
  IDENTIFIER_TYPES,
  type IdentifierType,
  normalizeIdentifier,
  type PhoneOptions,
} from "./normalize.ts";

/** One `identifier` row, without its lead. The normalised plain text never leaves this module. */
export interface HashedIdentifier {
  type: IdentifierType;
  normalizedFor: Destination;
  /** Lower-case hex SHA-256 of the UTF-8 bytes of the normalised value. */
  sha256: string;
}

/**
 * Normalise, then hash, in one step: there is no function that hashes an arbitrary string, so a value can't
 * be hashed without being normalised or hashed twice (a SHA-256 hex string is neither an email address nor a
 * phone number, and comes back null).
 */
export function hashIdentifier(
  type: IdentifierType,
  raw: string,
  destination: Destination,
  options: PhoneOptions = {},
): HashedIdentifier | null {
  const normalized = normalizeIdentifier(type, raw, destination, options);
  if (normalized === null) return null;
  return {
    type,
    normalizedFor: destination,
    sha256: createHash("sha256").update(normalized, "utf8").digest("hex"),
  };
}

/** What a form or CRM record holds, as typed. */
export type IdentifierInput = Partial<Record<IdentifierType, string | null>>;

/** Every identifier of one person, once per destination rule set. What can't be normalised is left out. */
export function identifiersFor(
  input: IdentifierInput,
  options: PhoneOptions = {},
): HashedIdentifier[] {
  return DESTINATIONS.flatMap((destination) =>
    IDENTIFIER_TYPES.flatMap((type) => {
      const raw = input[type];
      const hashed = raw ? hashIdentifier(type, raw, destination, options) : null;
      return hashed ? [hashed] : [];
    }),
  );
}
