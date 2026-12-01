import type { ConversionActionName } from "./events.ts";
import type { AdDestinationName } from "./routing.ts";

/**
 * What a conversion is called outside this system and what it is worth (docs/signal-design.md). The values
 * are assumptions chosen for the demo, not measurements. A change here is a new `SIGNAL_VERSION`.
 */
export const SIGNAL_VERSION = "signal-1";

export type SiteVertical = "b2b_saas" | "rehab" | "clinic" | "local_services";

export const CURRENCY = "USD";

/** Funnel position: sensitive sites send only this (neutral names). */
const STAGE: Record<ConversionActionName, 1 | 2 | 3 | 4 | 5> = {
  lead: 1,
  call: 1,
  mql: 2,
  qualified_call: 2,
  sql_accepted: 3,
  verified: 3,
  showed: 4,
  closed_won: 5,
  admit: 5,
};

/** The plain internal name per stage, for sites that aren't sensitive. */
const PLAIN_NAME = ["lead", "mql", "sql_accepted", "showed", "closed_won"] as const;

/**
 * Meta's or TikTok's event name, or the name of the Google conversion action or Microsoft goal. Never reveals
 * health information on a sensitive site.
 */
export function platformEventName(
  destination: AdDestinationName | "microsoft" | "tiktok",
  action: ConversionActionName,
  sensitive: boolean,
): string {
  const stage = STAGE[action];
  // TikTok's one event here is the website lead; a stage name is never sent to it (ADR 0015).
  if (destination === "meta" || destination === "tiktok") {
    if (stage === 1) return "Lead";
    return sensitive ? `stage_${stage}` : (PLAIN_NAME[stage - 1] as string);
  }
  return sensitive ? `synthetic_stage_${stage}` : `synthetic_${PLAIN_NAME[stage - 1]}`;
}

/** Every Google conversion action name a site can need. */
export function googleActionNames(): string[] {
  return [false, true].flatMap((sensitive) =>
    (["lead", "mql", "sql_accepted", "showed", "closed_won"] as const).map((action) =>
      platformEventName("google", action, sensitive),
    ),
  );
}

const SAAS_VALUES = [104, 260, 520, 650] as const;
const REHAB_VALUES = [32, 80, 160, 200, 400] as const;
/**
 * Clinic and local services: the SaaS rates times their average won value (400). **Estimates borrowed from SaaS
 * funnel rates**, kept by decision (2026-12-01): nothing about either business was measured.
 */
const SERVICE_VALUES = [16, 40, 80, 100] as const;

/**
 * The value of one event in USD. A sensitive site only ever sends its fixed table value; elsewhere
 * `closed_won` is the deal's amount, and no amount means no value (never an invented one).
 */
export function conversionValue(input: {
  vertical: SiteVertical;
  sensitive: boolean;
  action: ConversionActionName;
  dealAmount?: number | null;
}): number | null {
  const stage = STAGE[input.action];
  if (input.vertical === "rehab") return REHAB_VALUES[stage - 1] as number;
  const table = input.vertical === "b2b_saas" ? SAAS_VALUES : SERVICE_VALUES;
  if (stage < 5) return table[stage - 1] as number;
  // A sensitive non-rehab site has no fixed value for a won deal, so it sends none.
  if (input.sensitive) return null;
  const amount = input.dealAmount;
  return typeof amount === "number" && Number.isFinite(amount) && amount >= 0 ? amount : null;
}
