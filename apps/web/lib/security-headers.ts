/**
 * The headers on every response (docs/security/threat-model.md, "Response headers"). Set by
 * `next.config.ts`, so they cover pages, API routes, static files and the proxy's refusals.
 *
 * `script-src` allows inline scripts: Next.js writes its page data as inline scripts, and nonces would need
 * every page rendered per request behind the proxy. The one outside origin is Cloudflare's Turnstile, plus the
 * Tag Manager hosts when GTM_CONTAINER_ID is set. Any other tag or pixel needs its origins added here first.
 */
const TURNSTILE = "https://challenges.cloudflare.com";

/**
 * Hosts added only when GTM_CONTAINER_ID is set (the demo sites then load Tag Manager, which loads GA4 and the
 * Meta pixel). Sources, read 2026-12-03 from memory of the pages, to be re-checked in Zain's Tag Assistant run:
 *  - Google Tag Manager and Google tag (GA4): https://developers.google.com/tag-platform/security/guides/csp
 *    (script-src, img-src, connect-src: *.googletagmanager.com; img-src and connect-src also
 *    *.google-analytics.com and *.analytics.google.com).
 *  - Meta pixel: https://developers.facebook.com/docs/meta-pixel/ (the pixel code loads
 *    connect.facebook.net and sends its events and image beacon to www.facebook.com).
 */
const GTM_SCRIPT = ["https://www.googletagmanager.com", "https://connect.facebook.net"];
const GTM_IMG_CONNECT = [
  "https://*.googletagmanager.com",
  "https://*.google-analytics.com",
  "https://*.analytics.google.com",
  "https://www.facebook.com",
  "https://connect.facebook.net",
];

/**
 * `extraConnect` is the Sentry ingest origin from the DSN, when there is one: the browser SDK posts its events
 * there (next.config.ts). Nothing else is added.
 */
export function contentSecurityPolicy(
  development: boolean,
  extraConnect: string[] = [],
  gtm = false,
): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // `next dev` evaluates code for fast refresh; a built app doesn't.
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      ...(development ? ["'unsafe-eval'"] : []),
      TURNSTILE,
      ...(gtm ? GTM_SCRIPT : []),
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", ...(gtm ? GTM_IMG_CONNECT : [])],
    "font-src": ["'self'"],
    "connect-src": ["'self'", TURNSTILE, ...extraConnect, ...(gtm ? GTM_IMG_CONNECT : [])],
    "frame-src": [TURNSTILE],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

/**
 * Browser features no page of this app uses (the capture script, the forms and Turnstile's challenge need none
 * of them), switched off for the page and for every frame in it.
 */
export const DENIED_FEATURES = [
  "accelerometer",
  "bluetooth",
  "camera",
  "display-capture",
  "geolocation",
  "gyroscope",
  "hid",
  "magnetometer",
  "microphone",
  "midi",
  "payment",
  "serial",
  "usb",
  "xr-spatial-tracking",
] as const;

export function securityHeaders(options: {
  development: boolean;
  /** HSTS is for the production deployment only: a preview or a local run shouldn't pin its host. */
  production: boolean;
  /** Origins the browser may send to besides this site and Turnstile. */
  extraConnect?: string[];
  /** GTM_CONTAINER_ID is set: add the Tag Manager, GA4 and Meta pixel hosts. */
  gtm?: boolean;
}): { key: string; value: string }[] {
  return [
    {
      key: "Content-Security-Policy",
      value: contentSecurityPolicy(options.development, options.extraConnect, options.gtm),
    },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
      key: "Permissions-Policy",
      value: DENIED_FEATURES.map((feature) => `${feature}=()`).join(", "),
    },
    ...(options.production
      ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]
      : []),
  ];
}
