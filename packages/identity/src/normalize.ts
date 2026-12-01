/**
 * Each platform's formatting rules, applied to the value as the person typed it. `null` means "this can't be
 * turned into a value the platform would match": nothing is stored or sent, and nothing is guessed.
 *
 * - Google (Data Manager API): https://developers.google.com/data-manager/api/devguides/concepts/formatting
 * - Meta (Conversions API):
 *   https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/customer-information-parameters
 * - TikTok (Events API 2.0): https://business-api.tiktok.com/portal/docs/parameters/v1.3
 */

/**
 * Whose rules a hash was made by. Microsoft gets no user data (ADR 0016), so nothing is hashed for it.
 */
export const DESTINATIONS = ["google", "meta", "tiktok"] as const;
export type Destination = (typeof DESTINATIONS)[number];

export const IDENTIFIER_TYPES = ["email", "phone"] as const;
export type IdentifierType = (typeof IDENTIFIER_TYPES)[number];

const EMAIL = /^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/;
const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

export function normalizeEmail(raw: string, destination: Destination): string | null {
  // Google: "Trim leading, trailing and intermediate whitespace". Meta: leading and trailing only, so an
  // address with a space inside is refused for Meta.
  const email = (destination === "google" ? raw.replace(/\s+/g, "") : raw.trim()).toLowerCase();
  if (!EMAIL.test(email)) return null;
  // TikTok, like Meta: "trim any leading and trailing spaces" and lowercase.
  if (destination !== "google") return email;

  const [local = "", domain = ""] = email.split("@");
  if (!GMAIL_DOMAINS.has(domain)) return email;
  // Google, gmail.com and googlemail.com only: drop the plus tag and the dots before the @.
  const name = (local.split("+")[0] ?? "").replaceAll(".", "");
  return name ? `${name}@${domain}` : null;
}

export interface PhoneOptions {
  /**
   * Country calling code (digits, e.g. `1`) for a number written without one. Without it, a national number
   * is refused: both platforms need the country code, and we don't guess it.
   */
  defaultCallingCode?: string;
}

/** Digits and the usual separators. Letters (an extension, a vanity number) make the number ambiguous. */
const PHONE_CHARACTERS = /^\+?[\d\s().\-/]+$/;
/** E.164: at most 15 digits, no leading zero. Under 8 isn't a full international number here. */
const E164_DIGITS = /^[1-9]\d{7,14}$/;
const NANP_CODE = "1";

/** The full international number as digits (no `+`), or null. */
function internationalDigits(raw: string, { defaultCallingCode }: PhoneOptions): string | null {
  const text = raw.trim();
  if (!PHONE_CHARACTERS.test(text)) return null;

  if (text.startsWith("+") || text.startsWith("00")) {
    // `+44 (0)20 …`: the bracketed trunk zero is not dialled from abroad.
    return text.replace("(0)", "").replace(/\D/g, "").replace(/^0+/, "");
  }
  if (!defaultCallingCode) return null;
  if (!/^[1-9]\d{0,2}$/.test(defaultCallingCode)) {
    throw new TypeError("normalizePhone: defaultCallingCode must be 1 to 3 digits");
  }
  const digits = text.replace(/\D/g, "");
  if (defaultCallingCode === NANP_CODE) {
    if (digits.length === 10) return `${NANP_CODE}${digits}`;
    return digits.length === 11 && digits.startsWith(NANP_CODE) ? digits : null;
  }
  // Elsewhere only a number with its trunk zero is clearly national; without it, it might already carry
  // the country code.
  return digits.startsWith("0") ? `${defaultCallingCode}${digits.replace(/^0+/, "")}` : null;
}

export function normalizePhone(
  raw: string,
  destination: Destination,
  options: PhoneOptions = {},
): string | null {
  const digits = internationalDigits(raw, options);
  if (!digits || !E164_DIGITS.test(digits)) return null;
  // A North American number is exactly the code and 10 digits.
  if (digits.startsWith(NANP_CODE) && digits.length !== 11) return null;
  // Google and TikTok want E.164 with the plus sign; Meta wants the digits only.
  return destination === "meta" ? digits : `+${digits}`;
}

export function normalizeIdentifier(
  type: IdentifierType,
  raw: string,
  destination: Destination,
  options: PhoneOptions = {},
): string | null {
  if (type === "email") return normalizeEmail(raw, destination);
  if (type === "phone") return normalizePhone(raw, destination, options);
  throw new TypeError(`normalizeIdentifier: only ${IDENTIFIER_TYPES.join(" and ")} are hashed`);
}
