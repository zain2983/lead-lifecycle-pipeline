import type { ErrorClass } from "@repo/core";
import { z } from "zod";

/**
 * Microsoft's errors, from the documented shapes: `PartialErrors` (`BatchError`) in an answer, and the
 * `AdApiFaultDetail` (`Errors`) and `ApiFaultDetail` (`OperationErrors`, `BatchErrors`) faults.
 * Codes: https://learn.microsoft.com/en-us/advertising/guides/operation-error-codes?view=bingads-13
 *
 * UNVERIFIED: the REST fault's HTTP status and exact body; no request has been made.
 */
const errorSchema = z.looseObject({
  Code: z.number().int().nullish(),
  ErrorCode: z.string().nullish(),
  Message: z.string().nullish(),
  Index: z.number().int().nullish(),
});
export type MicrosoftError = z.infer<typeof errorSchema>;

const list = z.array(errorSchema.nullable()).nullish();
export const responseSchema = z.looseObject({
  PartialErrors: list,
  Errors: list,
  OperationErrors: list,
  BatchErrors: list,
  TrackingId: z.string().nullish(),
});

/** Every error an answer holds, whichever shape it has. */
export function microsoftErrors(response: unknown): MicrosoftError[] {
  const parsed = responseSchema.safeParse(response);
  if (!parsed.success) return [];
  const { PartialErrors, Errors, OperationErrors, BatchErrors } = parsed.data;
  return [PartialErrors, Errors, OperationErrors, BatchErrors]
    .flatMap((errors) => errors ?? [])
    .filter((error): error is MicrosoftError => error !== null);
}

const CODES: Record<number, ErrorClass> = {
  0: "transient",
  105: "auth",
  106: "config",
  108: "auth",
  109: "auth",
  117: "rate_limited",
  120: "auth",
  126: "auth",
  5606: "config",
  5612: "transient",
  5613: "config",
  5615: "retry_later",
  5627: "config",
};
const BAD_DATA = [
  5600, 5601, 5602, 5603, 5604, 5605, 5607, 5608, 5609, 5610, 5611, 5614, 5616, 5617, 5618, 5619,
  5620, 5621, 5622, 5623, 5624, 5625, 5626,
];
for (const code of BAD_DATA) CODES[code] = "bad_data";

/** Which class wins when an answer holds several: what a person must fix comes before what passes. */
const ORDER: readonly ErrorClass[] = [
  "auth",
  "config",
  "bad_data",
  "unclassified",
  "retry_later",
  "rate_limited",
  "transient",
];

export function classifyMicrosoftError(httpStatus: number, response: unknown): ErrorClass {
  if (httpStatus === 429) return "rate_limited";
  const errors = microsoftErrors(response);
  const known = errors.flatMap((e) => (e.Code == null ? [] : [CODES[e.Code]])).filter(Boolean);
  if (known.length > 0) return ORDER.find((c) => known.includes(c)) as ErrorClass;
  if (httpStatus === 401) return "auth";
  if (httpStatus >= 500) return "transient";
  return "unclassified";
}

export function describeMicrosoftError(httpStatus: number, response: unknown): string {
  const errors = microsoftErrors(response)
    .slice(0, 3)
    .map((e) => [e.Code, e.ErrorCode, e.Message].filter((part) => part != null).join(" "));
  return [`HTTP ${httpStatus}`, ...errors].join(", ").slice(0, 500);
}
