/**
 * Next calls this once when the server starts. With OTEL_EXPORTER_OTLP_ENDPOINT set it registers the tracer
 * provider, and Next then traces each request itself (docs/adr/0022). Node runtime only.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startTelemetry } = await import("@repo/telemetry/node");
  startTelemetry({ service: "web" });
}
