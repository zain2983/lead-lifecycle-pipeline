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
 * Meta pixel). Sources, read 2026-12-03:
 *  - Google Tag Manager, GA4 and Preview Mode (Tag Assistant):
 *    https://developers.google.com/tag-platform/security/guides/csp
 *    Google also lists https://*.google.<TLD> for each country domain; the demo is US-only, so only
 *    https://*.google.com is allowed.
 *  - Meta pixel: https://developers.facebook.com/docs/meta-pixel/advanced/ (script from connect.facebook.net;
 *    events go to https://www.facebook.com/tr, so img-src and connect-src name www.facebook.com).
 * The Preview Mode hosts are included whenever the variable is set: the policy can't tell a preview session.
 */
const GTM_HOST = "https://www.googletagmanager.com";
const GTM_PREVIEW = "https://tagmanager.google.com";
const GOOGLE_BEACONS = [
  GTM_HOST,
  "https://*.google-analytics.com",
  "https://*.google.com",
  "https://*.g.doubleclick.net",
];
const GTM_CSP = {
  script: [GTM_HOST, GTM_PREVIEW, "https://connect.facebook.net"],
  style: [GTM_HOST, GTM_PREVIEW, "https://fonts.googleapis.com"],
  img: [
    ...GOOGLE_BEACONS,
    "https://ssl.gstatic.com",
    "https://www.gstatic.com",
    "https://www.facebook.com",
  ],
  connect: [...GOOGLE_BEACONS, "https://pagead2.googlesyndication.com", "https://www.facebook.com"],
  font: ["https://fonts.gstatic.com", "data:"],
  frame: [GTM_HOST],
};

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
      ...(gtm ? GTM_CSP.script : []),
    ],
    "style-src": ["'self'", "'unsafe-inline'", ...(gtm ? GTM_CSP.style : [])],
    "img-src": ["'self'", "data:", ...(gtm ? GTM_CSP.img : [])],
    "font-src": ["'self'", ...(gtm ? GTM_CSP.font : [])],
    "connect-src": ["'self'", TURNSTILE, ...extraConnect, ...(gtm ? GTM_CSP.connect : [])],
    "frame-src": [TURNSTILE, ...(gtm ? GTM_CSP.frame : [])],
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
