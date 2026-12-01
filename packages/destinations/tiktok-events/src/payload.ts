import { type ConversionActionName, CURRENCY, platformEventName } from "@repo/core";
import { z } from "zod";

/**
 * One website lead as an Events API 2.0 web event (docs/adr/0015-microsoft-ads-and-tiktok.md). **Only the
 * website lead can be built**: `ttclid` is documented for web events only, and a CRM event needs a TikTok
 * lead's ID, which a website lead doesn't have. A sensitive site builds nothing.
 *
 * References (read 2026-12-01):
 * https://business-api.tiktok.com/portal/docs/report-app-web-offline-or-crm-events/v1.3
 * https://business-api.tiktok.com/portal/docs/parameters/v1.3
 */
const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "must be SHA-256 hex: never plain text");

export const tiktokEventSchema = z.strictObject({
  event: z.literal("Lead"),
  /** UTC seconds. */
  event_time: z.number().int().positive(),
  event_id: z.string().min(1, "event_id is empty"),
  user: z.strictObject({
    ttclid: z.string().min(1, "ttclid is required"),
    email: z.array(sha256).min(1).optional(),
    phone: z.array(sha256).min(1).optional(),
    user_agent: z.string().min(1).optional(),
  }),
  page: z.strictObject({ url: z.url("page.url is required for web events") }),
  properties: z
    .strictObject({ value: z.number().finite().min(0), currency: z.string().regex(/^[A-Z]{3}$/) })
    .optional(),
});
export type TikTokEvent = z.infer<typeof tiktokEventSchema>;

export interface TikTokConversion {
  /** The browser's event ID: TikTok deduplicates on it, the event name and the pixel. */
  eventId: string;
  action: ConversionActionName;
  sensitive: boolean;
  /** The form submission on the website, as opposed to a CRM stage. */
  websiteEvent: boolean;
  eventTime: Date;
  value: number | null;
  pageUrl: string | null | undefined;
  user: {
    ttclid: string | null | undefined;
    /** SHA-256 hex of the values normalised by TikTok's rules (@repo/identity). */
    emailSha256?: readonly string[];
    phoneSha256?: readonly string[];
    userAgent?: string | null;
  };
}

export type TikTokBuild = { ok: true; event: TikTokEvent } | { ok: false; problems: string[] };

/** The URL without its query or fragment, which can hold anything. */
const withoutQuery = (url: string | null | undefined) => url?.split(/[?#]/)[0] ?? "";

export function buildTikTokEvent(input: TikTokConversion): TikTokBuild {
  if (input.sensitive) return { ok: false, problems: ["a sensitive site sends TikTok nothing"] };
  if (!input.websiteEvent || input.action !== "lead") {
    return { ok: false, problems: ["only the website lead can be sent to TikTok"] };
  }
  const { user } = input;
  const time = Math.floor(input.eventTime.getTime() / 1000);
  const parsed = tiktokEventSchema.safeParse({
    event: platformEventName("tiktok", "lead", false),
    event_time: Number.isNaN(time) ? 0 : time,
    event_id: input.eventId,
    user: {
      ttclid: user.ttclid ?? "",
      ...(user.emailSha256?.length ? { email: [...user.emailSha256] } : {}),
      ...(user.phoneSha256?.length ? { phone: [...user.phoneSha256] } : {}),
      ...(user.userAgent ? { user_agent: user.userAgent } : {}),
    },
    page: { url: withoutQuery(input.pageUrl) },
    ...(input.value === null ? {} : { properties: { value: input.value, currency: CURRENCY } }),
  });
  if (parsed.success) return { ok: true, event: parsed.data };
  // The path and the rule, never the value.
  return {
    ok: false,
    problems: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
  };
}

/** The prefix every sent `ttclid` must carry. */
export const SYNTHETIC_TTCLID_PREFIX = "synthetic-ttclid-";

/**
 * Only labelled synthetic click IDs leave this machine: `test_event_code` is on every request, but what it
 * does is unverified (ADR 0015). There is no option that turns this off.
 */
export function sendRuleProblems(events: readonly TikTokEvent[]): string[] {
  return events.some((e) => !e.user.ttclid.startsWith(SYNTHETIC_TTCLID_PREFIX))
    ? [`ingest rule: the ttclid must start with ${SYNTHETIC_TTCLID_PREFIX}`]
    : [];
}
