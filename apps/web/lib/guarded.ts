import { errorText, logLine } from "@repo/core";
import { withSpan } from "@repo/telemetry";

/**
 * Run a route's work. Left to Next, a thrown error is logged with its whole message, which can quote what a
 * person sent; here it is logged redacted and answered as a 500.
 */
export async function guarded(route: string, work: () => Promise<Response>): Promise<Response> {
  try {
    return await withSpan(
      `route ${route}`,
      { route },
      async (span) => {
        const response = await work();
        span.setAttribute("http.response.status_code", response.status);
        return response;
      },
      { kind: "server" },
    );
  } catch (error) {
    console.error(
      logLine({
        msg: "route failed",
        route,
        error: `${error instanceof Error ? error.name : "Error"}: ${errorText(error, 300)}`,
      }),
    );
    return Response.json(
      { status: "unknown", error: "server_error" },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }
}
