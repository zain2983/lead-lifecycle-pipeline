import * as CookieConsent from "vanilla-cookieconsent";
import type { ConsentChoice } from "./consent.ts";

/**
 * The consent banner (vanilla-cookieconsent, MIT). Nothing is granted until the visitor chooses; the
 * callback gets the stored answer again on every later page load, and each change.
 */
export const BANNER_VERSION = "banner-1";

export interface BannerOptions {
  /** One answer per site. */
  siteKey: string;
  onChoice: (choice: Exclude<ConsentChoice, null>) => void;
}

export async function showConsentBanner({ siteKey, onChoice }: BannerOptions): Promise<void> {
  const answer = () =>
    onChoice({
      ads: CookieConsent.acceptedCategory("ads"),
      analytics: CookieConsent.acceptedCategory("analytics"),
    });
  await CookieConsent.run({
    cookie: { name: `llp_consent_${siteKey}` },
    // On by default in the library, which would hide the banner from test browsers.
    hideFromBots: false,
    categories: {
      necessary: { enabled: true, readOnly: true },
      analytics: {},
      ads: {},
    },
    onConsent: answer,
    onChange: answer,
    guiOptions: { consentModal: { layout: "box", position: "bottom right" } },
    language: {
      default: "en",
      translations: {
        en: {
          consentModal: {
            title: "Cookies on this demo",
            description:
              "Analytics and advertising cookies are off until you allow them. This is a demo site with synthetic data only.",
            acceptAllBtn: "Accept all",
            acceptNecessaryBtn: "Reject all",
            showPreferencesBtn: "Choose",
          },
          preferencesModal: {
            title: "Cookie choices",
            acceptAllBtn: "Accept all",
            acceptNecessaryBtn: "Reject all",
            savePreferencesBtn: "Save choices",
            sections: [
              {
                title: "Necessary",
                description: "Your cookie answer itself.",
                linkedCategory: "necessary",
              },
              {
                title: "Analytics",
                description: "A first-party session, to see which pages lead to a form.",
                linkedCategory: "analytics",
              },
              {
                title: "Advertising",
                description:
                  "Keeps the ad click ID and lets this lead be reported to the ad platform it came from.",
                linkedCategory: "ads",
              },
            ],
          },
        },
      },
    },
  });
}

/** Remove the banner from the page (the stored answer stays). */
export function removeConsentBanner(): void {
  CookieConsent.reset(false);
}
