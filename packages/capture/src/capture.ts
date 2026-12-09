import {
  type Attribution,
  cleanUrl,
  mergeAttribution,
  parseStored,
  readAttribution,
} from "./attribution.ts";
import { cookieString, gpcOn, navigationUrl, newEventId, readCookie } from "./browser.ts";
import { type ConsentChoice, consentSignals, consentSnapshot } from "./consent.ts";
import { CONSENT_WAIT_MS, type DataLayer, type DataLayerEvent, gtagOn } from "./data-layer.ts";
import { embedValues, hiddenAttribute, TYPEFORM_EMBED_TYPES } from "./embed.ts";
import {
  CLICK_PARAMS,
  HIDDEN_FIELDS,
  type HiddenField,
  UTM_PARAMS,
  UUID_PATTERN,
} from "./fields.ts";
import { decorateUrl, isLinked, linkedSession } from "./linker.ts";

/**
 * Browser capture for one site (PLAN Phase 9.1).
 *
 * What is kept where:
 * - click IDs and UTMs are read from the address at once and held **in memory**, so a form on the same page
 *   (or a later single-page route) carries them whatever the visitor answers; the server keeps the click IDs
 *   only with `ad_storage` and no GPC (docs/adr/0010-browser-capture-and-the-lead-form.md);
 * - **cookies and the session** need consent: the attribution cookie needs `ad_storage` and no GPC; the session handle
 *   and `POST /api/collect` need `ad_storage` or `analytics_storage`. Withdrawing deletes them and tells the
 *   server;
 * - links to linked domains are decorated only with `ad_storage` and no GPC;
 * - an embedded Typeform marked `data-llp-form` gets the same hidden fields in `data-tf-hidden`, with ad
 *   identifiers only with `ad_storage` and no GPC (docs/adr/0020-typeform.md).
 *
 * Install: create and `start()` as early as possible, then connect the consent banner to `setConsent`.
 */

export interface CaptureOptions {
  siteKey: string;
  /** `POST` target that opens or updates the session. */
  collectUrl: string;
  bannerVersion: string;
  /** Hosts (with port) whose links are decorated, e.g. the booking domain. */
  linkedHosts?: readonly string[];
  /**
   * The next three are on in every real install. The broken-install scenarios turn one off to show what is
   * lost without it.
   */
  readNavigationEntry?: boolean;
  applyConsentUpdates?: boolean;
  honourGpc?: boolean;
  window?: Window & typeof globalThis;
}

export interface LeadAccepted {
  eventId: string;
  metaPixelAllowed: boolean;
}

export interface Capture {
  start(): void;
  stop(): void;
  /** The banner's answer. Null: no answer. */
  setConsent(choice: ConsentChoice): void;
  /** Read the address again and push `llp.page_view` for a new path (also called on DOM changes). */
  pageView(): void;
  /** Every field of the form, hidden ones filled in: what a custom `fetch` submit must send. */
  leadPayload(form: HTMLFormElement): Record<string, string>;
  /** The server recorded the lead: push `llp.lead_accepted` and let the next submit have a new ID. */
  leadAccepted(form: HTMLFormElement, result: LeadAccepted): void;
  /**
   * Call from the Typeform embed's `onSubmit` with the form ID it passes: pushes `llp.lead_submit` with the
   * event ID that went into the hidden fields. The server answers Typeform, not the page, so there is no
   * `llp.lead_accepted`.
   */
  embedSubmitted(typeformId: string): void;
  attribution(): Attribution;
  sessionId(): string | null;
  /** Resolves when the session calls made so far have been answered. */
  flush(): Promise<void>;
}

const COOKIE_SECONDS = 90 * 24 * 60 * 60;
const FORM = "form[data-llp-form]";
const OWNED = "data-llp-hidden";
const ORIGINAL_HREF = "data-llp-href";
const EMBED = TYPEFORM_EMBED_TYPES.map((type) => `[data-llp-form][${type}]`).join(",");
declare global {
  interface Window {
    dataLayer?: DataLayer;
    /** Typeform's embed script, where the page loads it. `load` builds the embeds not built yet. */
    tf?: { load?: () => void };
  }
}

export function createCapture(options: CaptureOptions): Capture {
  const win = options.window ?? window;
  const doc = win.document;
  const {
    siteKey,
    linkedHosts = [],
    readNavigationEntry = true,
    applyConsentUpdates = true,
    honourGpc = true,
  } = options;
  const attributionCookie = `llp_attr_${siteKey}`;
  const sessionCookie = `llp_sid_${siteKey}`;

  let choice: ConsentChoice = null;
  let attribution: Attribution = {};
  let session: string | null = null;
  /** The last handle the server answered with, kept even if consent was withdrawn meanwhile. */
  let answered: string | null = null;
  /** A handle that arrived in a decorated link, adopted once consent allows a session. */
  let broughtSession: string | null = null;
  let lastPath: string | null = null;
  let lastSent = "";
  let observer: MutationObserver | null = null;
  let queue: Promise<void> = Promise.resolve();
  let started = false;
  const pending = new WeakMap<HTMLFormElement, string>();
  const submitted = new Set<string>();
  const accepted = new Set<string>();
  const embedIds = new WeakMap<Element, string>();
  /** Embeds the visitor has been in: rebuilding one would throw their answers away. */
  const entered = new WeakSet<Element>();

  const gpc = () => honourGpc && gpcOn(win);
  // GPC counts as refused for everything that keeps or passes on an ad identifier, as on the server.
  const adsGranted = () => choice?.ads === true && !gpc();
  const sessionAllowed = () => choice?.ads === true || choice?.analytics === true;
  const dataLayer = () => {
    win.dataLayer ??= [];
    return win.dataLayer;
  };
  const push = (entry: DataLayerEvent) => void dataLayer().push(entry);
  const secure = () => win.location.protocol === "https:";
  const setCookie = (name: string, value: string, maxAge = COOKIE_SECONDS) => {
    doc.cookie = cookieString(name, value, maxAge, secure());
  };
  const cookie = (name: string) => readCookie(doc.cookie, name);

  function refreshAttribution() {
    attribution = mergeAttribution(attribution, readAttribution(win.location.href));
  }

  function fieldValues(): Record<Exclude<HiddenField, "event_id">, string> {
    const snapshot = consentSnapshot(choice, gpc());
    // Meta's cookies are ad identifiers: read them only with ad_storage.
    const meta = (name: string) => (adsGranted() ? (cookie(name) ?? "") : "");
    const values = {
      fbc: meta("_fbc"),
      fbp: meta("_fbp"),
      session_id: session ?? "",
      landing_url: attribution.landing_url ?? "",
      page_url: cleanUrl(win.location.href) ?? "",
      consent_ad_storage: snapshot.ad_storage,
      consent_analytics_storage: snapshot.analytics_storage,
      consent_ad_user_data: snapshot.ad_user_data,
      consent_ad_personalization: snapshot.ad_personalization,
      consent_gpc: String(snapshot.gpc),
      banner_version: options.bannerVersion,
    } as Record<Exclude<HiddenField, "event_id">, string>;
    for (const name of [...CLICK_PARAMS, ...UTM_PARAMS]) values[name] = attribution[name] ?? "";
    return values;
  }

  /** The library's own input of that name in the form, made if the form has none. A visible field wins. */
  function hiddenInput(form: HTMLFormElement, name: HiddenField): HTMLInputElement | null {
    const existing = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    if (existing) return existing.type === "hidden" ? existing : null;
    const input = doc.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.setAttribute(OWNED, "");
    form.append(input);
    return input;
  }

  function fill(form: HTMLFormElement) {
    const values = fieldValues();
    for (const name of HIDDEN_FIELDS) {
      const input = hiddenInput(form, name);
      if (!input) continue;
      const value = name === "event_id" ? (pending.get(form) ?? "") : values[name];
      // Only write what changed, or the observer would loop.
      if (input.value !== value) input.value = value;
    }
  }

  function fillEmbed(embed: Element) {
    let id = embedIds.get(embed);
    if (!id) {
      id = newEventId(win.crypto);
      embedIds.set(embed, id);
    }
    const values = embedValues({ ...fieldValues(), event_id: id }, adsGranted());
    const current = embed.getAttribute("data-tf-hidden");
    const next = hiddenAttribute(current, values);
    if (next === (current ?? "")) return;
    embed.setAttribute("data-tf-hidden", next);
    // The frame was built with the old values. An inline widget nobody has touched is built again; the
    // other embed types keep theirs (rebuilding a button would bind it twice).
    const built = embed.getAttribute("data-tf-loaded") === "true";
    if (built && embed.hasAttribute("data-tf-widget") && !entered.has(embed) && win.tf?.load) {
      embed.removeAttribute("data-tf-loaded");
      win.tf.load();
    }
  }

  /** Focus moving into a frame is all the page can see of the visitor starting to answer. */
  function onBlur() {
    const embed = doc.activeElement?.closest(EMBED);
    if (embed) entered.add(embed);
  }

  function embedSubmitted(typeformId: string) {
    const matching = [...doc.querySelectorAll(EMBED)].filter((embed) =>
      TYPEFORM_EMBED_TYPES.some((type) => embed.getAttribute(type) === typeformId),
    );
    const embed = matching.find((found) => entered.has(found)) ?? matching[0];
    const id = embed && embedIds.get(embed);
    if (!embed || !id || submitted.has(id)) return;
    submitted.add(id);
    push({
      event: "llp.lead_submit",
      site_key: siteKey,
      form_id: embed.getAttribute("data-llp-form") ?? "",
      event_id: id,
    });
  }

  function decorate(link: HTMLAnchorElement) {
    const original = link.getAttribute(ORIGINAL_HREF) ?? link.getAttribute("href");
    if (!original || !isLinked(original, linkedHosts, win.location.href)) return;
    const next = adsGranted()
      ? decorateUrl(original, win.location.href, attribution, session)
      : original;
    if (!link.hasAttribute(ORIGINAL_HREF)) link.setAttribute(ORIGINAL_HREF, original);
    if (link.getAttribute("href") !== next) link.setAttribute("href", next);
  }

  function scan() {
    for (const form of doc.querySelectorAll<HTMLFormElement>(FORM)) fill(form);
    for (const embed of doc.querySelectorAll(EMBED)) fillEmbed(embed);
    if (linkedHosts.length === 0) return;
    for (const link of doc.querySelectorAll<HTMLAnchorElement>("a[href]")) decorate(link);
  }

  function pageView() {
    const before = JSON.stringify(attribution);
    refreshAttribution();
    const path = win.location.pathname;
    const newPath = path !== lastPath;
    if (newPath) {
      lastPath = path;
      push({ event: "llp.page_view", site_key: siteKey, page_path: path });
    }
    if (newPath || JSON.stringify(attribution) !== before) persist();
    scan();
  }

  async function collect(payload: Record<string, string>) {
    try {
      const response = await win.fetch(options.collectUrl, {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...payload,
          session_id: payload.session_id || session || answered || "",
        }),
      });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as { session_id?: unknown };
      if (typeof body.session_id === "string" && UUID_PATTERN.test(body.session_id)) {
        answered = body.session_id;
        // Consent may have been withdrawn while the answer was on its way.
        if (!sessionAllowed()) return;
        session = body.session_id;
        setCookie(sessionCookie, session);
        scan();
      }
    } catch {
      // A missing session never blocks a lead: the form carries the click IDs itself. Try again later.
      lastSent = "";
    }
  }

  /** Store what consent allows and tell the server when something it would store changed. */
  function persist(withdrawing = false) {
    if (adsGranted() && Object.keys(attribution).length > 0) {
      setCookie(attributionCookie, JSON.stringify(attribution));
    }
    if (!sessionAllowed() && !withdrawing) return;
    const values = fieldValues();
    const payload: Record<string, string> = { site_key: siteKey, ...values };
    // Ad identifiers travel only with ad_storage.
    if (!adsGranted()) {
      for (const name of [...CLICK_PARAMS, "fbc", "fbp"] as const) payload[name] = "";
      payload.landing_url = cleanUrl(win.location.origin + win.location.pathname) ?? "";
    }
    payload.session_id = session ?? broughtSession ?? "";
    payload.referrer = cleanUrl(doc.referrer) ?? "";
    // The page changes on every route; the session doesn't need a call for that alone.
    const signature = JSON.stringify({ ...payload, session_id: "", page_url: "" });
    if (signature === lastSent) return;
    lastSent = signature;
    queue = queue.then(() => collect(payload));
  }

  function setConsent(next: ConsentChoice) {
    if (!applyConsentUpdates) return;
    const before = JSON.stringify(choice);
    if (JSON.stringify(next) === before) return;
    // A session exists, or a call that may open one is on its way.
    const had = session !== null || lastSent !== "";
    choice = next;
    if (next) {
      const signals = consentSignals(next, gpc());
      gtagOn(dataLayer())("consent", "update", signals);
      push({ event: "llp.consent", site_key: siteKey, ...signals, gpc: gpc() });
    }
    if (adsGranted()) {
      // What an earlier page stored, under whatever this page's address says.
      attribution = mergeAttribution(parseStored(cookie(attributionCookie)), attribution);
    } else {
      setCookie(attributionCookie, "", 0);
    }
    if (sessionAllowed()) {
      session ??= storedSession();
      persist();
    } else {
      if (had) persist(true);
      session = null;
      setCookie(sessionCookie, "", 0);
    }
    scan();
  }

  /** The handle a decorated link brought, else this site's cookie. The server checks it either way. */
  function storedSession(): string | null {
    const stored = broughtSession ?? cookie(sessionCookie);
    return stored && UUID_PATTERN.test(stored) ? stored : null;
  }

  function onSubmit(event: Event) {
    const form = event.target;
    if (!(form instanceof win.HTMLFormElement) || !form.matches(FORM)) return;
    prepare(form);
  }

  /** The browser event ID is made here, at submit, once; a retry of the same submission keeps it. */
  function prepare(form: HTMLFormElement) {
    refreshAttribution();
    let id = pending.get(form);
    if (!id) {
      id = newEventId(win.crypto);
      pending.set(form, id);
    }
    fill(form);
    if (!submitted.has(id)) {
      submitted.add(id);
      push({ event: "llp.lead_submit", site_key: siteKey, form_id: formId(form), event_id: id });
    }
  }

  const formId = (form: HTMLFormElement) => form.getAttribute("data-llp-form") ?? "";

  /** Decorate again at the moment of use: a link added since the last scan, or a session just opened. */
  function onPointer(event: Event) {
    const link = (event.target as Element | null)?.closest?.("a[href]");
    if (link) decorate(link as HTMLAnchorElement);
  }

  const onPopState = () => pageView();
  const pointerEvents = ["pointerdown", "keydown", "click", "auxclick", "contextmenu"] as const;

  return {
    start() {
      if (started) return;
      started = true;
      gtagOn(dataLayer())("consent", "default", {
        ...consentSignals(null, gpc()),
        wait_for_update: CONSENT_WAIT_MS,
      });
      if (readNavigationEntry) attribution = readAttribution(navigationUrl(win));
      broughtSession = linkedSession(win.location.href);
      pageView();
      doc.addEventListener("submit", onSubmit, true);
      win.addEventListener("popstate", onPopState);
      win.addEventListener("blur", onBlur);
      if (linkedHosts.length > 0) {
        for (const name of pointerEvents) doc.addEventListener(name, onPointer, true);
      }
      // Forms and links added later: single-page routes, embeds, anything rendered after load.
      observer = new win.MutationObserver(() => pageView());
      observer.observe(doc.documentElement, { childList: true, subtree: true });
    },
    stop() {
      if (!started) return;
      started = false;
      observer?.disconnect();
      doc.removeEventListener("submit", onSubmit, true);
      win.removeEventListener("popstate", onPopState);
      win.removeEventListener("blur", onBlur);
      for (const name of pointerEvents) doc.removeEventListener(name, onPointer, true);
    },
    setConsent,
    pageView,
    embedSubmitted,
    leadPayload(form) {
      prepare(form);
      const payload: Record<string, string> = {};
      for (const [name, value] of new win.FormData(form)) {
        if (typeof value === "string") payload[name] = value;
      }
      return payload;
    },
    leadAccepted(form, { eventId, metaPixelAllowed }) {
      pending.delete(form);
      fill(form);
      if (accepted.has(eventId)) return;
      accepted.add(eventId);
      push({
        event: "llp.lead_accepted",
        site_key: siteKey,
        form_id: formId(form),
        event_id: eventId,
        meta_pixel_allowed: metaPixelAllowed,
      });
    },
    attribution: () => ({ ...attribution }),
    sessionId: () => session,
    flush: () => queue,
  };
}
