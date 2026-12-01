/**
 * The headers on every response (docs/security/threat-model.md, "Response headers"). Set by
 * `next.config.ts`, so they cover pages, API routes, static files and the proxy's refusals.
 *
 * `script-src` allows inline scripts: Next.js writes its page data as inline scripts, and nonces would need
 * every page rendered per request behind the proxy. The one outside origin is Cloudflare's Turnstile. A tag
 * manager or an ad pixel added to a page needs its origins added here first.
 */
const TURNSTILE = "https://challenges.cloudflare.com";

export function contentSecurityPolicy(development: boolean): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // `next dev` evaluates code for fast refresh; a built app doesn't.
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      ...(development ? ["'unsafe-eval'"] : []),
      TURNSTILE,
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:"],
    "font-src": ["'self'"],
    "connect-src": ["'self'", TURNSTILE],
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

export function securityHeaders(options: {
  development: boolean;
  /** HSTS is for the production deployment only: a preview or a local run shouldn't pin its host. */
  production: boolean;
}): { key: string; value: string }[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(options.development) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    ...(options.production
      ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]
      : []),
  ];
}
