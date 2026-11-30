import { findScenario } from "../../../lib/sites/scenarios.ts";

/**
 * The redirect between an ad and its landing page. `broken` forwards the path only; `fixed` forwards the
 * query string too, byte for byte. The location is relative, so it stays on the host that was asked.
 */
export async function GET(request: Request, { params }: { params: Promise<{ mode: string }> }) {
  const found = findScenario("redirect", (await params).mode);
  if (!found) return new Response(null, { status: 404 });
  const query = found.mode === "fixed" ? new URL(request.url).search : "";
  return new Response(null, {
    status: 307,
    headers: { location: `/scenarios/redirect/${found.mode}${query}` },
  });
}
