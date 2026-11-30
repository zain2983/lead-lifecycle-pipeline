import { loadEnv } from "@repo/core";

/** What the demo pages need from the environment, read on the server at request time. */
export function demoConfig() {
  const env = loadEnv(["leadForm"]);
  const booking = new URL(env.BOOKING_BASE_URL);
  return {
    turnstileSiteKey: env.TURNSTILE_SITE_KEY ?? null,
    bookingOrigin: booking.origin,
    /** Links to this host are decorated. */
    bookingHost: booking.host,
  };
}
