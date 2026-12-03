import { loadEnv } from "@repo/core";

/** Locally the second domain is another host name of the same server: cookies don't cross it. */
const LOCAL_BOOKING = "http://127.0.0.1:3100";

/** What the demo pages need from the environment, read on the server at request time. */
export function demoConfig() {
  const env = loadEnv(["leadForm"]);
  // Hosted without a second domain: the booking link stays on this one, and nothing is decorated.
  const url = env.BOOKING_BASE_URL ?? (process.env.VERCEL ? undefined : LOCAL_BOOKING);
  const booking = url ? new URL(url) : undefined;
  return {
    turnstileSiteKey: env.TURNSTILE_SITE_KEY ?? null,
    gtmContainerId: env.GTM_CONTAINER_ID ?? null,
    /** Empty: the booking page is a relative link. */
    bookingOrigin: booking?.origin ?? "",
    /** Links to these hosts are decorated. */
    linkedHosts: booking ? [booking.host] : [],
  };
}
