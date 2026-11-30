/**
 * A stand-in for an ad platform's pixel endpoint, on this origin, so the ad-blocker scenario has a request to
 * block without calling any platform. It records nothing.
 */
export function GET() {
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
