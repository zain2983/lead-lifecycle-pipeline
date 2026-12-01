import { z } from "zod";
import { DEMO_SITE_KEYS } from "../capture/sites.ts";

/** Which questions fill which lead column. Matched by the field's `ref` or ID; default ref `llp_<role>`. */
export const FIELD_ROLES = [
  "email",
  "first_name",
  "last_name",
  "phone",
  "company",
  "message",
  /** Optional yes/no or legal question about advertising use. It can only restrict consent. */
  "consent",
] as const;
export type FieldRole = (typeof FIELD_ROLES)[number];

const key = z.string().regex(/^[A-Za-z0-9_-]{1,255}$/);

const formsSchema = z.record(
  key,
  z.strictObject({
    /** The site comes from here, never from a hidden field: a visitor can edit those. */
    site: z.enum(DEMO_SITE_KEYS as [string, ...string[]]),
    fields: z.partialRecord(z.enum(FIELD_ROLES), key).default({}),
  }),
);

export type TypeformForms = z.infer<typeof formsSchema>;
export type TypeformForm = TypeformForms[string];

/** `TYPEFORM_FORMS`, or a throw that names what is wrong without quoting it. */
export function parseForms(text: string): TypeformForms {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("TYPEFORM_FORMS is not JSON");
  }
  const parsed = formsSchema.safeParse(value);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new Error("TYPEFORM_FORMS doesn't map a form ID to a demo site and known field roles");
  }
  return parsed.data;
}
