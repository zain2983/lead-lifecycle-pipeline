// Normalise per destination, hash once (PLAN Phase 8.4). Only email addresses and phone numbers are ever
// hashed here. IP address, user agent, fbc and fbp are sent as they are or not at all, never hashed, so this
// package has no way to take them.
export {
  type HashedIdentifier,
  hashIdentifier,
  type IdentifierInput,
  identifiersFor,
} from "./hash.ts";
export {
  DESTINATIONS,
  type Destination,
  IDENTIFIER_TYPES,
  type IdentifierType,
  normalizeEmail,
  normalizeIdentifier,
  normalizePhone,
  type PhoneOptions,
} from "./normalize.ts";
