/**
 * Google Tag Manager on the demo pages (integrations/gtm/README.md). Three rules, each tested in
 * test/gtm.test.ts:
 *  - no GTM_CONTAINER_ID, no snippet;
 *  - never on a sensitive site (not loaded at all, not just "no tags fire");
 *  - only after `capture.start()` has pushed the Consent Mode defaults.
 * There is no fallback iframe for visitors without scripts: it would load Tag Manager without consent.
 */
export function gtmOption(
  site: { sensitive: boolean },
  config: { gtmContainerId: string | null },
): { gtmContainerId?: string } {
  return !site.sensitive && config.gtmContainerId ? { gtmContainerId: config.gtmContainerId } : {};
}

interface GtmWindow {
  dataLayer?: unknown[];
}
interface GtmDocument {
  getElementById(id: string): unknown;
  createElement(tag: "script"): { id: string; async: boolean; src: string };
  head: { appendChild(node: unknown): unknown };
}

/** Google's standard loader snippet, written out. Idempotent: a second call adds nothing. */
export function loadGtm(containerId: string, win: GtmWindow, doc: GtmDocument): void {
  const id = "llp-gtm";
  if (doc.getElementById(id)) return;
  win.dataLayer ??= [];
  win.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
  const script = doc.createElement("script");
  script.id = id;
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(containerId)}`;
  doc.head.appendChild(script);
}
