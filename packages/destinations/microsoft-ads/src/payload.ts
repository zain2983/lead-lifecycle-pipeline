import { type ConversionActionName, CURRENCY, platformEventName } from "@repo/core";
import { z } from "zod";

/**
 * The two Campaign Management requests (docs/adr/0016-microsoft-ads-and-tiktok.md), one row each. There is
 * no field here that could carry an email, a phone number or anything else about a person: a conversion is a
 * click ID, a goal name, a time and a value.
 *
 * References (read 2026-12-01):
 * https://learn.microsoft.com/en-us/advertising/campaign-management-service/offlineconversion?view=bingads-13
 * https://learn.microsoft.com/en-us/advertising/campaign-management-service/offlineconversionadjustment?view=bingads-13
 */
const clickId = z.string().min(1, "MicrosoftClickId is required");
const goal = z.string().min(1).max(100);
const utc = z.iso.datetime();
const currency = z.string().regex(/^[A-Z]{3}$/);
const amount = z.number().finite().min(0);

const conversionSchema = z.strictObject({
  MicrosoftClickId: clickId,
  ConversionName: goal,
  ConversionTime: utc,
  ConversionValue: amount.optional(),
  ConversionCurrencyCode: currency.optional(),
});
export const applyRequestSchema = z.strictObject({
  OfflineConversions: z.array(conversionSchema).length(1),
});

const adjustmentBase = {
  MicrosoftClickId: clickId,
  ConversionName: goal,
  ConversionTime: utc,
  AdjustmentTime: utc,
};
const adjustmentSchema = z.discriminatedUnion("AdjustmentType", [
  z.strictObject({ ...adjustmentBase, AdjustmentType: z.literal("Retract") }),
  z.strictObject({
    ...adjustmentBase,
    AdjustmentType: z.literal("Restate"),
    AdjustmentValue: amount,
    AdjustmentCurrencyCode: currency,
  }),
]);
export const adjustmentRequestSchema = z.strictObject({
  OfflineConversionAdjustments: z.array(adjustmentSchema).length(1),
});

export type MicrosoftApplyRequest = z.infer<typeof applyRequestSchema>;
export type MicrosoftAdjustmentRequest = z.infer<typeof adjustmentRequestSchema>;
export type MicrosoftRequest = MicrosoftApplyRequest | MicrosoftAdjustmentRequest;

export type MicrosoftBuild<T> = { ok: true; request: T } | { ok: false; problems: string[] };

/** Microsoft refuses a conversion older than this. */
export const MICROSOFT_MAX_AGE_MS = 90 * 24 * 60 * 60_000;

export interface MicrosoftConversion {
  action: ConversionActionName;
  sensitive: boolean;
  /** When it happened. With the click ID and goal name it identifies the conversion: never changed. */
  eventTime: Date;
  value: number | null;
  msclkid: string | undefined;
}

/** The goal's name in the account. Neutral on a sensitive site. */
export function microsoftGoalName(action: ConversionActionName, sensitive: boolean): string {
  return platformEventName("microsoft", action, sensitive);
}

const iso = (time: Date) => (Number.isNaN(time.getTime()) ? "" : time.toISOString());

function checked<T>(schema: z.ZodType<T>, value: unknown, problems: string[]): MicrosoftBuild<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      // The path and the rule, never the value.
      problems.push(`${issue.path.join(".")}: ${issue.message}`);
    }
  }
  return parsed.success && problems.length === 0
    ? { ok: true, request: parsed.data }
    : { ok: false, problems };
}

export function buildApplyRequest(
  input: MicrosoftConversion,
  now: Date = new Date(),
): MicrosoftBuild<MicrosoftApplyRequest> {
  const problems: string[] = [];
  const age = now.getTime() - input.eventTime.getTime();
  if (age < 0) problems.push("ConversionTime is in the future");
  if (age > MICROSOFT_MAX_AGE_MS) problems.push("ConversionTime is more than 90 days ago");
  return checked(
    applyRequestSchema,
    {
      OfflineConversions: [
        {
          MicrosoftClickId: input.msclkid ?? "",
          ConversionName: microsoftGoalName(input.action, input.sensitive),
          ConversionTime: iso(input.eventTime),
          ...(input.value === null
            ? {}
            : { ConversionValue: input.value, ConversionCurrencyCode: CURRENCY }),
        },
      ],
    },
    problems,
  );
}

export type MicrosoftAdjustment = Omit<MicrosoftConversion, "value"> & {
  /** When the correction was confirmed. */
  adjustmentTime: Date;
} & ({ type: "retract" } | { type: "restate"; total: number });

export function buildAdjustmentRequest(
  input: MicrosoftAdjustment,
  now: Date = new Date(),
): MicrosoftBuild<MicrosoftAdjustmentRequest> {
  const problems: string[] = [];
  if (input.adjustmentTime < input.eventTime) {
    problems.push("AdjustmentTime is before the conversion");
  }
  if (input.adjustmentTime > now) problems.push("AdjustmentTime is in the future");
  if (now.getTime() - input.eventTime.getTime() > MICROSOFT_MAX_AGE_MS) {
    problems.push("ConversionTime is more than 90 days ago");
  }
  return checked(
    adjustmentRequestSchema,
    {
      OfflineConversionAdjustments: [
        {
          AdjustmentType: input.type === "retract" ? "Retract" : "Restate",
          MicrosoftClickId: input.msclkid ?? "",
          ConversionName: microsoftGoalName(input.action, input.sensitive),
          ConversionTime: iso(input.eventTime),
          AdjustmentTime: iso(input.adjustmentTime),
          ...(input.type === "restate"
            ? { AdjustmentValue: input.total, AdjustmentCurrencyCode: CURRENCY }
            : {}),
        },
      ],
    },
    problems,
  );
}

/** The prefix every uploaded click ID must carry. */
export const SYNTHETIC_MSCLKID_PREFIX = "synthetic-msclkid-";

export const rowsOf = (request: MicrosoftRequest) =>
  "OfflineConversions" in request
    ? request.OfflineConversions
    : request.OfflineConversionAdjustments;

/**
 * Only labelled synthetic click IDs leave this machine: there is no test mode, so everything sent is real to
 * the account. The same rule as Google's (ADR 0004). There is no option that turns it off.
 */
export function sendRuleProblems(request: MicrosoftRequest): string[] {
  return rowsOf(request).some((r) => !r.MicrosoftClickId.startsWith(SYNTHETIC_MSCLKID_PREFIX))
    ? [`ingest rule: the msclkid must start with ${SYNTHETIC_MSCLKID_PREFIX}`]
    : [];
}
