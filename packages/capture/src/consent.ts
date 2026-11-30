/**
 * Consent Mode v2 and Global Privacy Control, as pure functions.
 *
 * Two views of the same choice:
 * - **signals**, what the tags are told: denied until the visitor grants (the Consent Mode default);
 * - **record**, what is stored with a lead: `unspecified` until the visitor answers, because "nobody
 *   answered" is not "denied", and never "granted".
 *
 * GPC (ADR 0005, R4): `ad_personalization` is denied whatever the banner says.
 */

/** What the visitor chose in the banner. Null: no answer yet. */
export type ConsentChoice = { ads: boolean; analytics: boolean } | null;

export type ConsentSignal = "granted" | "denied";
export type ConsentValue = ConsentSignal | "unspecified";

export interface ConsentSignals {
  ad_storage: ConsentSignal;
  analytics_storage: ConsentSignal;
  ad_user_data: ConsentSignal;
  ad_personalization: ConsentSignal;
}

export interface ConsentSnapshot {
  ad_storage: ConsentValue;
  analytics_storage: ConsentValue;
  ad_user_data: ConsentValue;
  ad_personalization: ConsentValue;
  gpc: boolean;
}

const signal = (granted: boolean): ConsentSignal => (granted ? "granted" : "denied");

export function consentSignals(choice: ConsentChoice, gpc: boolean): ConsentSignals {
  const ads = choice?.ads === true;
  return {
    ad_storage: signal(ads),
    analytics_storage: signal(choice?.analytics === true),
    ad_user_data: signal(ads),
    ad_personalization: signal(ads && !gpc),
  };
}

export function consentSnapshot(choice: ConsentChoice, gpc: boolean): ConsentSnapshot {
  if (choice) return { ...consentSignals(choice, gpc), gpc };
  return {
    ad_storage: "unspecified",
    analytics_storage: "unspecified",
    ad_user_data: "unspecified",
    ad_personalization: gpc ? "denied" : "unspecified",
    gpc,
  };
}
