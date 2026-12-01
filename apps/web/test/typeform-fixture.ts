import { randomUUID } from "node:crypto";

/**
 * A `form_response` delivery in the documented shape
 * (https://www.typeform.com/developers/webhooks/example-payload/), with synthetic values. Not a captured
 * delivery: none has been received. The `phone_number` answer isn't in that page's list (UNVERIFIED).
 * Used by the route tests and the browser test's fake embed.
 */
export interface FixtureResponse {
  formId: string;
  token?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  company?: string;
  message?: string;
  /** The yes/no question `llp_consent`. Absent: not answered. */
  consent?: boolean;
  hidden?: Record<string, string>;
  submittedAt?: Date;
  landedAt?: Date;
}

/** Typeform's times are to the second. */
const seconds = (at: Date) => at.toISOString().replace(/\.\d{3}Z$/, "Z");

export function typeformDelivery(input: FixtureResponse) {
  const submittedAt = input.submittedAt ?? new Date();
  const token = input.token ?? randomUUID().replaceAll("-", "");
  const answers: Record<string, unknown>[] = [];
  const add = (ref: string, fieldType: string, type: string, value: unknown) => {
    if (value === undefined) return;
    answers.push({ type, [type]: value, field: { id: `id_${ref}`, type: fieldType, ref } });
  };
  add("llp_first_name", "short_text", "text", input.firstName ?? "Sana");
  add("llp_last_name", "short_text", "text", input.lastName ?? "Example");
  add("llp_email", "email", "email", input.email ?? `tf.${token.slice(0, 10)}@example.com`);
  add("llp_phone", "phone_number", "phone_number", input.phone);
  add("llp_company", "short_text", "text", input.company);
  add("llp_message", "long_text", "text", input.message);
  add("llp_consent", "yes_no", "boolean", input.consent);
  return {
    event_id: `evt_${randomUUID().slice(0, 12)}`,
    event_type: "form_response",
    form_response: {
      form_id: input.formId,
      token,
      submitted_at: seconds(submittedAt),
      landed_at: seconds(input.landedAt ?? new Date(submittedAt.getTime() - 60_000)),
      hidden: input.hidden ?? {},
      definition: {
        id: input.formId,
        title: "Contact (synthetic)",
        fields: answers.map((a) => a.field),
      },
      answers,
    },
  };
}
