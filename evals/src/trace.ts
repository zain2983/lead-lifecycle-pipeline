import type { LogDetail } from "@repo/agent-runtime";
import type { CaseRun } from "./record.ts";

/** What the harness reads from a Sim run log, and the redacted copy it keeps as evidence. */

interface Span {
  name: string;
  type: string;
  status?: string;
  durationMs?: number;
  duration?: number;
  tokens?: { input?: number; output?: number };
  input?: unknown;
  output?: unknown;
  children?: Span[];
}

/**
 * Block types an eval run may execute: none of them calls out of Sim except the Agent block's model request.
 * Anything else (HubSpot, a webhook, a Human block, a tool call) counts as a write call and fails the harness.
 */
const SAFE_SPAN_TYPES = new Set([
  "workflow",
  "start_trigger",
  "condition",
  "function",
  "agent",
  "model",
  "guardrails",
  "response",
]);

/** The Agent block's retry setting: the most requests a failed block may have made. */
export const AGENT_MAX_TRIES = 3;

const spans = (list: Span[]): Span[] => list.flatMap((s) => [s, ...spans(s.children ?? [])]);

export type TraceFacts = Pick<
  CaseRun,
  | "durationMs"
  | "agentMs"
  | "costUsd"
  | "modelCostUsd"
  | "inputTokens"
  | "outputTokens"
  | "modelCalls"
  | "writeCalls"
>;

export function traceFacts(log: LogDetail): TraceFacts {
  const all = spans(log.traceSpans as unknown as Span[]);
  const agents = all.filter((s) => s.type === "agent");
  let modelCalls = 0;
  for (const agent of agents) {
    const seen = spans(agent.children ?? []).filter((s) => s.type === "model").length;
    // A failed block's retries may leave no segment, so assume the most it could have sent.
    modelCalls += agent.status === "error" ? Math.max(seen, AGENT_MAX_TRIES) : Math.max(seen, 1);
  }
  const total = (values: (number | undefined)[]) => {
    const known = values.filter((v) => typeof v === "number");
    return known.length ? known.reduce((a, b) => a + b, 0) : null;
  };
  const items = (log.cost as { items?: { category?: string; cost?: number }[] } | null)?.items;
  const agentMs = total(agents.map((a) => a.durationMs ?? a.duration));
  return {
    durationMs: log.totalDurationMs,
    agentMs: agentMs === null ? null : Math.round(agentMs),
    costUsd: log.cost?.total ?? null,
    modelCostUsd: total((items ?? []).filter((i) => i.category === "model").map((i) => i.cost)),
    inputTokens: total(agents.map((a) => a.tokens?.input)),
    outputTokens: total(agents.map((a) => a.tokens?.output)),
    modelCalls,
    writeCalls: all.filter((s) => !SAFE_SPAN_TYPES.has(s.type)).map((s) => `${s.type}:${s.name}`),
  };
}

const SECRET_KEY = /^(api[-_]?key|authorization|credential|password|secret|accessToken|token)$/i;
const SECRET_TEXT = /AIza[0-9A-Za-z_-]{10,}|pat-[a-z0-9]+-[a-z0-9-]{10,}|sk-[A-Za-z0-9_-]{16,}/g;
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const PHONE = /\+\d[\d ().-]{7,}\d/g;

export function redactText(text: string): string {
  return text
    .replace(SECRET_TEXT, "<redacted>")
    .replace(EMAIL, "<redacted>@$1")
    .replace(PHONE, "<redacted phone>");
}

export function redact(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(redact);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [
      key,
      SECRET_KEY.test(key) && v ? "<redacted>" : redact(v),
    ]),
  );
}

/** A Condition block's output repeats everything upstream; only its decision is kept. */
function trim(span: Span): Span {
  const children = span.children?.map(trim);
  const kept: Span = { ...span, ...(children && { children }) };
  if (span.type !== "condition" || !span.output || typeof span.output !== "object") return kept;
  const { conditionResult, selectedTitle } = span.output as Record<string, unknown>;
  return { ...kept, input: "<trimmed>", output: { conditionResult, selectedTitle } };
}

/**
 * The `GET /api/v2/logs/{runId}` answer as evidence: secrets, emails and phones redacted. Left out to keep
 * the files readable: `workflowState` (the deployed version, the same for every case) and what Condition
 * blocks pass through.
 */
export function evidenceLog(log: LogDetail): unknown {
  const { httpStatus, requestId, workflowState, ...rest } = log as LogDetail & {
    workflowState?: unknown;
  };
  return redact({ ...rest, traceSpans: (log.traceSpans as unknown as Span[]).map(trim) });
}
