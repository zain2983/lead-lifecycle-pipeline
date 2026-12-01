import type { ErrorClass } from "@repo/core";

/**
 * TikTok's return codes: https://business-api.tiktok.com/portal/docs/return-codes-appendix/v1.3
 * (read 2026-12-01). It is the Business API's general table.
 *
 * UNVERIFIED: which of these the events endpoint returns, and with which HTTP status; no request has been made.
 */
const CODES: Record<number, ErrorClass> = {
  40000: "bad_data",
  40001: "config",
  40002: "bad_data",
  40006: "bad_data",
  40007: "config",
  40016: "rate_limited",
  40050: "duplicate",
  40100: "rate_limited",
  40102: "auth",
  40104: "auth",
  40105: "auth",
  40118: "config",
  40125: "config",
  40132: "rate_limited",
  40133: "rate_limited",
  40202: "transient",
  40300: "config",
  40301: "config",
  50000: "transient",
  50002: "transient",
  51305: "transient",
  60001: "retry_later",
};

export function classifyTikTokError(httpStatus: number, code: number | null): ErrorClass {
  const known = code === null ? undefined : CODES[code];
  if (known) return known;
  if (httpStatus === 429) return "rate_limited";
  if (code === null && httpStatus === 401) return "auth";
  if (httpStatus >= 500 || (code !== null && code >= 50000 && code < 60000)) return "transient";
  return "unclassified";
}
