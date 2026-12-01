/**
 * The one way something reaches a log or a stored error message (docs/security/threat-model.md, "Logs").
 * Emails, phones, IP addresses, click IDs and credentials are found by their shape; names have none, so they
 * are removed by the key they sit under. A name in free text with no key is not found: don't log free text
 * that came from a person.
 */

import { trace } from "@opentelemetry/api";

const REDACTED = "[redacted]";

/** Keys whose value is personal data or a secret, whatever it looks like. Compared without `_` and `-`. */
const SENSITIVE_KEYS = new Set([
  ...["email", "emailaddress", "phone", "phonenumber", "mobilephone", "em", "ph", "fn", "ln"],
  ...["firstname", "lastname", "fullname", "company", "companyname", "approver", "comment"],
  ...["ip", "ipaddress", "clientip", "clientipaddress", "useragent", "clientuseragent"],
  ...["gclid", "gbraid", "wbraid", "fbclid", "fbc", "fbp", "msclkid", "ttclid"],
  ...["microsoftclickid", "developertoken"],
  ...["token", "accesstoken", "refreshtoken", "idtoken", "clientsecret", "secret", "apikey"],
  ...["password", "passcode", "authorization", "cookie", "testeventcode"],
]);
const sensitive = (key: string) => SENSITIVE_KEYS.has(key.toLowerCase().replace(/[_-]/g, ""));

/** `key: "value"` or `"key":"value"` inside text: a JSON body or a printed object in an error message. */
const KEYED_IN_TEXT =
  /(["']?(?<![A-Za-z_-])([A-Za-z][A-Za-z_-]*)\b["']?\s*[:=]\s*)(["'])(?:\\.|(?!\3)[^\\])*\3/g;

const PATTERNS: readonly [RegExp, string][] = [
  // Before emails: `user:password@host` looks like one.
  [/\b(postgres(?:ql)?:\/\/)[^\s/"'@]+@/gi, `$1${REDACTED}@`],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, `Bearer ${REDACTED}`],
  [/\bpat-[A-Za-z0-9-]{8,}/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, REDACTED],
  [/\b(?:EAA[A-Za-z0-9]{20,}|ya29\.[\w-]+|GOCSPX-[\w-]+|sk-[\w-]{16,})/g, REDACTED],
  [/\b1\/\/[\w-]{20,}/g, REDACTED],
  [/(?<![\w-])eyJ[\w-]+\.[\w-]+\.[\w-]+/g, REDACTED],
  [
    /\b(gclid|gbraid|wbraid|fbclid|fbc|fbp|msclkid|ttclid|access_token|refresh_token|client_secret|passcode|password|api_?key|token)=[^&\s"'<>]+/gi,
    `$1=${REDACTED}`,
  ],
  // An OAuth authorization code, only as a query parameter: elsewhere "code=" is an error code.
  [/([?&]code=)[^&\s"'<>]+/g, `$1${REDACTED}`],
  [/\bfb\.\d\.\d{6,}\.[\w-]+/g, "[click-id]"],
  // Starts only where a token starts, so a long run of text is scanned once, not once per character.
  [
    /(?<![^\s"'<>()[\]{},;:=/?&\\@])[^\s"'<>()[\]{},;:=/?&\\@]+(?:@|%40)(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/gu,
    "[email]",
  ],
  [/(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?!\.?\d)/g, "[ip]"],
  [/(?<![\w:.])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])/gi, "[ip]"],
  [
    /(?<![\w:.])(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?(?![\w:])/gi,
    "[ip]",
  ],
  [/(?:\+|%2B)\d{1,3}(?:[\s().-]|%20)*\d(?:(?:[\s().-]|%20)*\d){6,13}/g, "[phone]"],
  [/(?<![\w-])\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?![\w-])/g, "[phone]"],
];

export function redactText(text: string): string {
  const keyed = text.replace(KEYED_IN_TEXT, (match, lead: string, key: string, quote: string) =>
    sensitive(key) ? `${lead}${quote}${REDACTED}${quote}` : match,
  );
  return PATTERNS.reduce((out, [pattern, to]) => out.replace(pattern, to), keyed);
}

/** A copy safe to log: sensitive keys blanked, every string passed through `redactText`. */
export function redact(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(redact);
  if (value instanceof Error) return errorText(value);
  if (value instanceof Date) return value.toISOString();
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      sensitive(key) && inner !== null && inner !== undefined ? REDACTED : redact(inner),
    ]),
  );
}

/** The active trace and span IDs (docs/adr/0022): nothing when no span is active. */
function traceIds(): Record<string, string> {
  const span = trace.getActiveSpan()?.spanContext();
  return span && trace.isSpanContextValid(span)
    ? { trace_id: span.traceId, span_id: span.spanId }
    : {};
}

/** One structured log line, with the trace and span IDs when a span is active. */
export function logLine(event: Record<string, unknown>): string {
  return JSON.stringify({ ...(redact(event) as Record<string, unknown>), ...traceIds() });
}

/**
 * An error as one safe string, with the platform's own words kept apart from what identifies a person. A
 * Prisma error quotes the whole query, values included, so only its last line (the reason) is kept.
 */
export function errorText(error: unknown, maxLength = 600): string {
  if (!(error instanceof Error)) return redactText(String(error)).slice(0, maxLength);
  let { message } = error;
  if (error.name.startsWith("PrismaClient")) {
    const { code } = error as Error & { code?: string };
    const reason = message.trim().split("\n").at(-1) ?? "";
    message = code ? `${code}: ${reason}` : reason;
  }
  // Redacted before it is cut, so a value can't survive by being split at the limit.
  return redactText(message).slice(0, maxLength);
}
