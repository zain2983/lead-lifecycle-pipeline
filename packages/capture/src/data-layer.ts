import type { ConsentSignals } from "./consent.ts";

/**
 * The `dataLayer` the GTM container reads (integrations/gtm/). It is **deterministic**: the same actions
 * push the same entries, with the same keys in the same order, and nothing else. No timestamps, no random
 * values except the browser event ID, and never a form value, an email, a phone number or a click ID.
 *
 * In order of appearance:
 *
 * | Entry | When | Keys |
 * |---|---|---|
 * | `gtag("consent","default",…)` | once, first | the four signals, all `denied`, `wait_for_update: 500` |
 * | `llp.page_view` | once per path shown | `site_key`, `page_path` (no query) |
 * | `gtag("consent","update",…)` | the visitor answers or changes the answer | the four signals |
 * | `llp.consent` | right after each update | `site_key`, the four signals, `gpc` |
 * | `llp.lead_submit` | once per event ID, at submit | `site_key`, `form_id`, `event_id` |
 * | `llp.lead_accepted` | once per event ID, after the server recorded the lead | `site_key`, `form_id`, `event_id`, `meta_pixel_allowed` |
 *
 * `meta_pixel_allowed` is the server's routing decision for Meta (ADR 0005, R5 and R6): the Pixel `Lead`
 * fires only then, with `event_id` as its `eventID`, so it can never claim what the server wouldn't send.
 */
export type DataLayer = unknown[];

export type DataLayerEvent =
  | { event: "llp.page_view"; site_key: string; page_path: string }
  | ({ event: "llp.consent"; site_key: string } & ConsentSignals & { gpc: boolean })
  | { event: "llp.lead_submit"; site_key: string; form_id: string; event_id: string }
  | {
      event: "llp.lead_accepted";
      site_key: string;
      form_id: string;
      event_id: string;
      meta_pixel_allowed: boolean;
    };

export const CONSENT_WAIT_MS = 500;

/** `gtag()` as Google's snippet defines it: the `arguments` object itself is pushed. */
export function gtagOn(dataLayer: DataLayer): (...args: unknown[]) => void {
  return function gtag() {
    // biome-ignore lint/complexity/noArguments: Consent Mode reads the arguments object, not an array.
    dataLayer.push(arguments);
  };
}
