import type { InstallOptions } from "../../components/demo/capture-provider.tsx";
import type { SubmitMode } from "../../components/demo/lead-form.tsx";

/**
 * The broken-install scenarios (PLAN Phase 9.5). Each has a `broken` page and a `fixed` page that differ in
 * one thing; `e2e/broken-installs.spec.ts` shows the loss on the first and the fix on the second.
 */
export const MODES = ["broken", "fixed"] as const;
export type Mode = (typeof MODES)[number];

export interface Scenario {
  title: string;
  broken: string;
  fixed: string;
  /** The one thing the broken page changes. */
  install?: Partial<Omit<InstallOptions, "siteKey">>;
  submitMode?: SubmitMode;
  /** The page holds an embedded form (a local stand-in) instead of the site's own. */
  embed?: "typeform";
}

export const SCENARIOS = {
  redirect: {
    title: "A redirect drops the query string",
    broken: "The ad's link goes through a redirect that forwards the path only.",
    fixed: "The redirect forwards the query string with the path.",
  },
  "late-tracking": {
    title: "A single-page app starts tracking late",
    broken:
      "The router rewrites the address before tracking starts, and tracking only reads the address.",
    fixed: "Tracking also reads the URL the document was loaded with (the navigation entry).",
    install: { readNavigationEntry: false },
  },
  "custom-fetch": {
    title: "A custom fetch submit drops the hidden fields",
    broken: "The page builds the request from the visible fields, so the hidden ones never leave.",
    fixed: "The page sends capture.leadPayload(form): every field of the form.",
    submitMode: "visible-fields",
  },
  "second-domain": {
    title: "A second domain without link decoration",
    broken: "The link to the booking domain carries nothing, and cookies don't cross domains.",
    fixed: "The link is decorated with the click ID and the session handle.",
    install: { linkedHosts: [] },
  },
  consent: {
    title: "The consent banner isn't wired to the tags",
    broken: "The visitor accepts, but no consent update is made: everything stays unspecified.",
    fixed:
      "The banner's answer updates consent. A rejection is recorded too: the lead arrives without its click ID, and nothing is sent.",
    install: { applyConsentUpdates: false },
  },
  gpc: {
    title: "Global Privacy Control is ignored",
    broken: "The browser asks not to be sold or shared, and the install never reads the signal.",
    fixed:
      "GPC is detected: ad_personalization stays denied, the signal is stored with the lead, and no click ID is kept.",
    install: { honourGpc: false },
  },
  typeform: {
    title: "An embedded Typeform gets no hidden fields",
    broken:
      "The embed's frame knows nothing about the page it sits on: the click ID stays on the page.",
    fixed:
      "The embed is marked data-llp-form: capture puts the click ID, consent and event ID in data-tf-hidden.",
    embed: "typeform",
  },
  pixel: {
    title: "An ad blocker stops the pixel",
    broken: "The conversion exists only as a browser pixel request, which the blocker drops.",
    fixed: "The server records the conversion with the browser event ID, whatever the pixel does.",
    submitMode: "pixel-only",
  },
} as const satisfies Record<string, Scenario>;

export type ScenarioName = keyof typeof SCENARIOS;

export function findScenario(
  name: string,
  mode: string,
): { name: ScenarioName; mode: Mode; scenario: Scenario } | null {
  if (!Object.hasOwn(SCENARIOS, name) || !(MODES as readonly string[]).includes(mode)) return null;
  const key = name as ScenarioName;
  return { name: key, mode: mode as Mode, scenario: SCENARIOS[key] };
}
