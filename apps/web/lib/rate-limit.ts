import { createHmac } from "node:crypto";
import type { PrismaClient } from "@repo/db";

/**
 * Fixed-window rate limits in Postgres, per route and client address (docs/adr/0012-rate-limits.md). One
 * upsert per request, so it counts across every server instance. The address is never stored or logged: only
 * an HMAC of it that also covers the route and the window, so two windows can't be linked.
 */
export const RATE_LIMITS = {
  /** A page view sends one or two; offices share an address. */
  collect: { limit: 120, windowSeconds: 60 },
  lead: { limit: 10, windowSeconds: 10 * 60 },
  /** Approve and Reject: bounds passcode guesses. */
  console: { limit: 10, windowSeconds: 60 },
  oauth: { limit: 10, windowSeconds: 60 },
  /** Wrong passcodes on the console pages' Basic auth; right ones are given back. */
  console_auth: { limit: 20, windowSeconds: 5 * 60 },
  /** Refused GoHighLevel deliveries; a good signature is given back. */
  gohighlevel: { limit: 300, windowSeconds: 60 },
  /** Refused Typeform deliveries; a good signature is given back. */
  typeform: { limit: 300, windowSeconds: 60 },
  /** Refused HubSpot deliveries (and oversized ones); a good signature is given back. */
  hubspot: { limit: 300, windowSeconds: 60 },
} as const;

export type RateLimitedRoute = keyof typeof RATE_LIMITS;

/** Rows older than this are deleted. Also done by `pnpm ops sweep`. */
export const RATE_LIMIT_RETENTION_MS = 24 * 60 * 60 * 1000;

export interface RateLimitOptions {
  now?: () => number;
  env?: Record<string, string | undefined>;
}

/**
 * The address to count. Vercel sets `x-real-ip` and overwrites `x-forwarded-for`, so there a caller can't
 * choose it. Anywhere else the header is whatever the caller sent. IPv6 is counted by its /64, which is what
 * one subscriber holds.
 */
export function clientAddress(headers: Headers, onVercel: boolean): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0];
  const raw = ((onVercel ? headers.get("x-real-ip") : undefined) ?? forwarded)?.trim();
  if (!raw) return "unknown";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(raw)?.[1];
  if (mapped) return mapped;
  if (!raw.includes(":")) return raw;
  const [head = "", tail] = raw.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(zeros).fill("0"), ...right];
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

function countedIn(request: Request, route: RateLimitedRoute, options: RateLimitOptions) {
  const env = options.env ?? process.env;
  const now = options.now?.() ?? Date.now();
  const windowMs = RATE_LIMITS[route].windowSeconds * 1000;
  const start = now - (now % windowMs);
  // Keyed by a secret every instance already has, so the hash of an IPv4 address can't be searched.
  const hash = createHmac("sha256", `rate-limit:v1:${env.DATABASE_URL ?? ""}`)
    .update(`${route}\n${start}\n${clientAddress(request.headers, Boolean(env.VERCEL))}`)
    .digest("hex");
  return { env, now, windowMs, start, hash };
}

/** Take back one count, in the window `options.now` falls in. */
export async function forgiveRateLimit(
  prisma: PrismaClient,
  request: Request,
  route: RateLimitedRoute,
  options: RateLimitOptions = {},
): Promise<void> {
  const { start, hash } = countedIn(request, route, options);
  await prisma.$executeRaw`
    UPDATE rate_limit_window SET count = GREATEST(count - 1, 0)
    WHERE route = ${route} AND client_hash = ${hash}
      AND window_start = to_timestamp(${start / 1000}::double precision)`;
}

/** Count this request. Returns the 429 to answer with when it is over the limit, otherwise null. */
export async function rateLimit(
  prisma: PrismaClient,
  request: Request,
  route: RateLimitedRoute,
  options: RateLimitOptions = {},
): Promise<Response | null> {
  const { env, now, windowMs, start, hash } = countedIn(request, route, options);
  const { limit } = RATE_LIMITS[route];
  // Local runs only (the browser tests all come from one address); ignored on Vercel.
  const scale = env.VERCEL ? 1 : Math.max(1, Number(env.RATE_LIMIT_SCALE) || 1);
  const [row] = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO rate_limit_window (route, client_hash, window_start, count)
    VALUES (${route}, ${hash}, to_timestamp(${start / 1000}::double precision), 1)
    ON CONFLICT (route, client_hash, window_start)
    DO UPDATE SET count = rate_limit_window.count + 1
    RETURNING count`;
  const count = row?.count ?? 1;
  if (count === 1) {
    await prisma.rateLimitWindow.deleteMany({
      where: { windowStart: { lt: new Date(now - RATE_LIMIT_RETENTION_MS) } },
    });
  }
  if (count <= limit * scale) return null;
  return Response.json(
    { status: "rejected", error: "rate_limited" },
    {
      status: 429,
      headers: {
        "retry-after": String(Math.max(1, Math.ceil((start + windowMs - now) / 1000))),
        "cache-control": "no-store",
      },
    },
  );
}
