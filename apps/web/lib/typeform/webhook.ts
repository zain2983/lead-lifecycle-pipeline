import { errorText, logLine } from "@repo/core";
import { boundedBody } from "../bounded-body.ts";
import type { TypeformForm, TypeformForms } from "./config.ts";
import type { TypeformOutcome } from "./ingest.ts";
import type { TypeformResponsePayload } from "./payload.ts";
import { type LeadAnswers, leadAnswers, parsePayload, reservedProblem } from "./payload.ts";
import { SIGNATURE_HEADER, verifyTypeform } from "./signature.ts";

/** A long form's definition and answers fit well inside this; a longer body is refused unread. */
export const MAX_BODY_BYTES = 256 * 1024;
/** How soon a delivery refused by the daily cap may be tried again. Typeform chooses its own interval. */
const CAP_RETRY_SECONDS = 180;

export interface TypeformWebhookConfig {
  secret: string;
  forms: TypeformForms;
  /** Count this request against the limit on refused ones; the 429 to answer with when it is spent. */
  limit: () => Promise<Response | null>;
  /** Take the count back: the signature held. */
  forgive: () => Promise<void>;
  ingest: (
    form: TypeformForm,
    payload: TypeformResponsePayload,
    answers: LeadAnswers & { email: string },
  ) => Promise<TypeformOutcome>;
}

const answer = (status: number, body: Record<string, unknown>, headers: HeadersInit = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

function refuse(status: number, error: string, detail: Record<string, unknown> = {}): Response {
  console.warn(logLine({ msg: "typeform webhook rejected", error, ...detail }));
  return answer(status, { ok: false, error, ...detail });
}

/** Acknowledged and dropped: a retry could never make it a lead. */
function ignore(reason: string, detail: Record<string, unknown> = {}): Response {
  console.info(logLine({ msg: "typeform webhook ignored", reason, ...detail }));
  return answer(200, { ok: true, ignored: reason });
}

/**
 * POST /api/webhooks/typeform (docs/adr/0020-typeform.md). In this order: the limit, the signature over the
 * raw bytes, then parsing, whose form it is, the synthetic-data guard and one transaction. Never 404 or 410:
 * Typeform disables a webhook that answers either.
 */
export async function handleTypeformWebhook(
  request: Request,
  config: TypeformWebhookConfig,
): Promise<Response> {
  const limited = await config.limit();
  if (limited) return limited;
  const rawBody = await boundedBody(request, MAX_BODY_BYTES);
  if (!rawBody) return refuse(413, "body_too_large");
  const check = verifyTypeform(rawBody, request.headers.get(SIGNATURE_HEADER), config.secret);
  if (!check.ok) return refuse(401, "invalid_signature", { reason: check.reason });
  await config.forgive();

  const parsed = parsePayload(rawBody.toString("utf8"));
  if (parsed.kind === "invalid") return refuse(400, "unreadable", { issues: parsed.issues });
  if (parsed.kind === "ignored") return ignore("event_type", { type: parsed.type });
  const { payload } = parsed;
  const formId = payload.form_response.form_id;
  const form = Object.hasOwn(config.forms, formId) ? config.forms[formId] : undefined;
  if (!form) return ignore("other_form");
  const answers = leadAnswers(payload, form);
  const problem = reservedProblem(payload, answers);
  if (problem || !answers.email) return ignore(problem ?? "no_email", { formId });

  try {
    const result = await config.ingest(form, payload, { ...answers, email: answers.email });
    if (result.outcome === "daily_cap") {
      // Nothing was stored. Typeform retries a 429 for 10 hours, which may reach the next UTC day.
      console.warn(logLine({ msg: "typeform webhook over the daily cap", formId }));
      return answer(
        429,
        { ok: false, error: "daily_cap" },
        { "retry-after": String(CAP_RETRY_SECONDS) },
      );
    }
    console.info(logLine({ msg: "typeform response", formId, ...result }));
    const { leadId: _, ...body } = result;
    return answer(200, { ok: true, ...body });
  } catch (error) {
    // Nothing was committed. Typeform retries a 500.
    console.error(
      logLine({
        msg: "typeform webhook not stored",
        error: `${error instanceof Error ? error.name : "Error"}: ${errorText(error, 300)}`,
      }),
    );
    return answer(500, { ok: false, error: "storage_failed" });
  }
}
