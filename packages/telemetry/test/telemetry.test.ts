import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { logLine } from "@repo/core";
import { afterEach, describe, expect, it } from "vitest";
import { annotate, spanAttributes, traceFields, withSpan } from "../src/index.ts";
import { startTelemetry } from "../src/node.ts";

describe("off by default", () => {
  it("registers nothing without an endpoint, and spans are no-ops", async () => {
    const telemetry = startTelemetry({ service: "test", env: {} });
    expect(telemetry.enabled).toBe(false);
    expect(await withSpan("x", {}, async () => 7)).toBe(7);
    expect(traceFields()).toEqual({});
    expect(JSON.parse(logLine({ msg: "hi" }))).toEqual({ msg: "hi" });
  });
});

describe("attributes", () => {
  it("redacts personal data and secrets, and drops empty values", () => {
    const attrs = spanAttributes({
      id: "abc",
      email: "pat@example.com",
      note: "mail pat@example.com or +1 201-555-0142",
      token: "pat-na1-0123456789abcdef",
      gclid: "Cj0KCQ",
      skipped: undefined,
      count: 3,
    });
    expect(attrs).toEqual({
      id: "abc",
      email: "[redacted]",
      note: "mail [email] or [phone]",
      token: "[redacted]",
      gclid: "[redacted]",
      count: 3,
    });
  });
});

describe("with an exporter", () => {
  const exporter = new InMemorySpanExporter();
  afterEach(() => exporter.reset());

  it("nests spans, tags log lines with the trace, and records a failure as redacted text", async () => {
    const telemetry = startTelemetry({ service: "test", exporter });
    expect(telemetry.enabled).toBe(true);
    let line = "";
    await expect(
      withSpan("outer", { lead: "L1" }, async () => {
        await withSpan("inner", {}, async () => {
          annotate({ state: "ok" });
          line = logLine({ msg: "inside" });
        });
        throw new Error("boom for pat@example.com");
      }),
    ).rejects.toThrow("boom");
    const spans = exporter.getFinishedSpans();
    const inner = spans.find((span) => span.name === "inner");
    const outer = spans.find((span) => span.name === "outer");
    expect(inner?.parentSpanContext?.spanId).toBe(outer?.spanContext().spanId);
    expect(inner?.attributes).toMatchObject({ state: "ok" });
    expect(outer?.status).toMatchObject({ code: 2, message: "boom for [email]" });
    expect(JSON.parse(line)).toMatchObject({
      msg: "inside",
      trace_id: inner?.spanContext().traceId,
      span_id: inner?.spanContext().spanId,
    });
    await telemetry.shutdown();
  });
});
