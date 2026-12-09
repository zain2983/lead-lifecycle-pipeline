import {
  CLICK_PARAMS,
  cleanUrl,
  decodeEmbedValue,
  HIDDEN_FIELDS,
  META_COOKIES,
  UUID_PATTERN,
} from "@repo/capture";
import { isReservedEmail } from "@repo/core";
import { z } from "zod";
import { type CaptureFields, captureShape } from "../capture/request.ts";
import { isFictionalPhone } from "../lead/submit.ts";
import { FIELD_ROLES, type FieldRole, type TypeformForm } from "./config.ts";

/**
 * Typeform's `form_response` webhook
 * (https://www.typeform.com/developers/webhooks/example-payload/), read into what a lead needs. Only the
 * parts used are checked; everything else is kept for the stored copy.
 */

const field = z.looseObject({ id: z.string(), ref: z.string().optional() });
const answer = z.looseObject({ type: z.string(), field });
export type Answer = z.infer<typeof answer>;

const time = z.iso.datetime({ offset: true });

const envelope = z.looseObject({
  event_id: z.string().min(1).max(200),
  event_type: z.string(),
});

const response = envelope.extend({
  form_response: z.looseObject({
    form_id: z.string().min(1).max(255),
    token: z.string().min(1).max(255),
    submitted_at: time,
    landed_at: time.optional(),
    hidden: z.record(z.string(), z.unknown()).optional(),
    definition: z.looseObject({ fields: z.array(field).optional() }).optional(),
    answers: z.array(answer).max(500).default([]),
  }),
});
export type TypeformResponsePayload = z.infer<typeof response>;

export type Parsed =
  | { kind: "response"; payload: TypeformResponsePayload }
  | { kind: "ignored"; type: string }
  | { kind: "invalid"; issues: string[] };

const invalid = (error: z.ZodError): Parsed => ({
  kind: "invalid",
  // Paths and codes only: a message could quote an answer.
  issues: error.issues.slice(0, 10).map((issue) => `${issue.path.join(".")} (${issue.code})`),
});

export function parsePayload(text: string): Parsed {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: "invalid", issues: ["not JSON"] };
  }
  const head = envelope.safeParse(value);
  if (!head.success) return invalid(head.error);
  // A partial response (`form_response_partial`) isn't a submission.
  if (head.data.event_type !== "form_response") {
    return { kind: "ignored", type: head.data.event_type.slice(0, 60) };
  }
  const full = response.safeParse(value);
  return full.success ? { kind: "response", payload: full.data } : invalid(full.error);
}

/**
 * The hidden fields `@repo/capture` set, validated one at a time with `/api/lead`'s rules: a value that
 * fails is dropped (never cut), and the rest stay. Consent that can't be read is `unspecified`.
 */
export function hiddenFields(hidden: Record<string, unknown> = {}) {
  const decoded: Record<string, string> = {};
  for (const name of HIDDEN_FIELDS) {
    const value = Object.hasOwn(hidden, name) ? hidden[name] : undefined;
    if (typeof value === "string") decoded[name] = decodeEmbedValue(value);
  }
  const capture = Object.fromEntries(
    Object.entries(captureShape).map(([name, schema]) => {
      const checked = schema.safeParse(decoded[name]);
      return [name, checked.success ? checked.data : schema.parse(undefined)];
    }),
  ) as CaptureFields;
  const eventId = decoded.event_id;
  return {
    capture,
    eventId: eventId && UUID_PATTERN.test(eventId) ? eventId : undefined,
  };
}

const wanted = (form: TypeformForm, role: FieldRole) => form.fields[role] ?? `llp_${role}`;
const isField = (candidate: Answer["field"], name: string) =>
  candidate.ref === name || candidate.id === name;

/** The answer filling a role: by ref or ID, and for email and phone otherwise by answer type. */
function answerFor(answers: Answer[], form: TypeformForm, role: FieldRole): Answer | undefined {
  const named = answers.find((a) => isField(a.field, wanted(form, role)));
  if (named || form.fields[role]) return named;
  const type = role === "email" ? "email" : role === "phone" ? "phone_number" : undefined;
  return type ? answers.find((a) => a.type === type) : undefined;
}

/** The words of an answer, whichever of the documented shapes holds them. */
function answerText(found: Answer | undefined): string | undefined {
  if (!found) return undefined;
  const value = found[found.type] as unknown;
  const text =
    typeof value === "string" ? value : (value as { label?: unknown } | undefined)?.label;
  return typeof text === "string" && text.trim() ? text.trim() : undefined;
}

/**
 * What the consent question said. `unreadable`: it was answered with something that isn't yes or no, or the
 * configured question isn't on the form. Both restrict, as `no` does.
 */
export type ConsentAnswer = "yes" | "no" | "unanswered" | "unreadable";

function consentAnswer(payload: TypeformResponsePayload, form: TypeformForm): ConsentAnswer {
  const { answers, definition } = payload.form_response;
  const found = answerFor(answers, form, "consent");
  if (found) {
    if (found.type !== "boolean" || typeof found.boolean !== "boolean") return "unreadable";
    return found.boolean ? "yes" : "no";
  }
  const configured = form.fields.consent;
  if (configured && definition?.fields && !definition.fields.some((f) => isField(f, configured))) {
    return "unreadable";
  }
  return "unanswered";
}

export interface LeadAnswers {
  email: string | undefined;
  first_name: string | undefined;
  last_name: string | undefined;
  phone: string | undefined;
  company: string | undefined;
  message: string | undefined;
  consent: ConsentAnswer;
}

/** `/api/lead`'s length limits. A longer answer is dropped, never cut. */
const LIMITS = { first_name: 100, last_name: 100, phone: 40, company: 200, message: 2000 };

export function leadAnswers(payload: TypeformResponsePayload, form: TypeformForm): LeadAnswers {
  const { answers } = payload.form_response;
  const text = (role: keyof typeof LIMITS) => {
    const found = answerText(answerFor(answers, form, role));
    return found && found.length <= LIMITS[role] ? found : undefined;
  };
  const email = answerText(answerFor(answers, form, "email"))?.toLowerCase();
  return {
    email: email && email.length <= 254 ? email : undefined,
    first_name: text("first_name"),
    last_name: text("last_name"),
    phone: text("phone"),
    company: text("company"),
    message: text("message"),
    consent: consentAnswer(payload, form),
  };
}

const EMAIL_LIKE = /[^\s@<>()[\]"',;:=/?&]+@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/gu;

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(strings);
}

const reserved = (email: string) => isReservedEmail(email) && !email.endsWith(".test");

/**
 * Synthetic data only: every address anywhere in the answers or hidden fields must be on a reserved domain,
 * and every phone answer a reserved fictional number. Names and phones typed into free text can't be told.
 */
export function reservedProblem(
  payload: TypeformResponsePayload,
  lead: LeadAnswers,
): "no_email" | "email_not_reserved" | "phone_not_reserved" | null {
  const { answers, hidden } = payload.form_response;
  if (!lead.email) return "no_email";
  const written = [...answers, ...Object.values(hidden ?? {})].flatMap(strings);
  const emails = written.flatMap(
    (text) => decodeEmbedValue(text).toLowerCase().match(EMAIL_LIKE) ?? [],
  );
  if (![lead.email, ...emails].every(reserved) || !z.email().safeParse(lead.email).success) {
    return "email_not_reserved";
  }
  const phones = answers
    .filter((a) => a.type === "phone_number")
    .map((a) => String(a.phone_number));
  if (lead.phone) phones.push(lead.phone);
  return phones.every(isFictionalPhone) ? null : "phone_not_reserved";
}

/**
 * The copy that is stored: the response as received, except that page addresses in the hidden fields are
 * reduced as everywhere else, and without `ads` (`adIdentifiersAllowed`) the click IDs and Meta cookie values
 * are left out. A sensitive site keeps no free text, so only the answers that fill its lead
 * (and the consent answer) and our own hidden fields are kept.
 */
export function storedCopy(
  payload: TypeformResponsePayload,
  form: TypeformForm,
  sensitive: boolean,
  ads: boolean,
): Record<string, unknown> {
  const { form_response: full } = payload;
  const hidden = full.hidden && { ...full.hidden };
  for (const name of ["landing_url", "page_url"]) {
    const value = hidden?.[name];
    if (hidden && typeof value === "string") {
      hidden[name] = cleanUrl(decodeEmbedValue(value), { clickIds: ads }) ?? "";
    }
  }
  if (!ads) for (const name of [...CLICK_PARAMS, ...META_COOKIES]) delete hidden?.[name];
  if (!sensitive) return { ...payload, form_response: { ...full, hidden } };
  const roles = FIELD_ROLES.filter((role) => role !== "company" && role !== "message");
  const kept = new Set(roles.map((role) => answerFor(full.answers, form, role)));
  return {
    event_id: payload.event_id,
    event_type: payload.event_type,
    form_response: {
      form_id: full.form_id,
      token: full.token,
      submitted_at: full.submitted_at,
      landed_at: full.landed_at,
      hidden:
        hidden &&
        Object.fromEntries(
          HIDDEN_FIELDS.flatMap((name) => (name in hidden ? [[name, hidden[name]]] : [])),
        ),
      answers: full.answers
        .filter((a) => kept.has(a))
        .map((a) => ({
          type: a.type,
          [a.type]: a[a.type],
          field: { id: a.field.id, ref: a.field.ref },
        })),
    },
  };
}
