"use client";

import { type FormEvent, useState } from "react";
import { testLead } from "../../lib/demo/test-lead.ts";
import { useCapture } from "./capture-provider.tsx";
import { Turnstile } from "./turnstile.tsx";

/**
 * `capture`: the correct integration, sending every field of the form. The other two are broken installs on
 * purpose: `visible-fields` hand-builds the body from what the visitor typed, and `pixel-only` fires a
 * browser pixel and never tells the server.
 */
export type SubmitMode = "capture" | "visible-fields" | "pixel-only";

export interface LeadFormProps {
  siteKey: string;
  formId: string;
  sensitive?: boolean;
  turnstileSiteKey: string | null;
  submitMode?: SubmitMode;
  /** Scenario pages only: a stand-in for an ad pixel, on this origin. Nothing goes to an ad platform. */
  pixelStub?: boolean;
  button?: string;
  /** The demo sites: a button that fills the form with made-up details and sends it. */
  generator?: boolean;
}

const VISIBLE = ["first_name", "last_name", "email", "phone", "company", "message"] as const;
const PIXEL_STUB = "/scenarios/pixel-stub";

interface Answer {
  status: "recorded" | "already_recorded" | "rejected" | "unknown" | "daily_cap" | "pixel_only";
  event_id?: string;
  error?: string;
  error_codes?: string[];
  fields?: string[];
  hubspot?: "upserted" | "queued" | "not_configured";
  meta_pixel_allowed?: boolean;
  daily_cap?: number;
  recorded_run?: unknown;
}

const HUBSPOT_TEXT = {
  upserted: "The contact was written to the CRM.",
  queued: "The CRM write didn't finish: it is queued and will be retried.",
  not_configured: "No CRM is connected to this deployment: nothing was sent to one.",
};

const fireStubPixel = (eventId: string) => {
  new Image().src = `${PIXEL_STUB}?event=Lead&eid=${encodeURIComponent(eventId)}`;
};

export function LeadForm(props: LeadFormProps) {
  const { siteKey, formId, sensitive = false, submitMode = "capture", pixelStub = false } = props;
  const capture = useCapture();
  const [token, setToken] = useState<string | null>(null);
  const [problem, setProblem] = useState<string>();
  const [round, setRound] = useState(0);
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<Answer>();

  if (!props.turnstileSiteKey) return <p role="alert">This form is not configured.</p>;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!capture || !token || sending) return;
    const all = capture.leadPayload(form);
    const eventId = all.event_id ?? "";
    if (submitMode === "pixel-only") {
      fireStubPixel(eventId);
      setAnswer({ status: "pixel_only", event_id: eventId });
      return;
    }
    const sent =
      submitMode === "capture"
        ? all
        : {
            ...Object.fromEntries(VISIBLE.map((name) => [name, all[name] ?? ""])),
            event_id: eventId,
          };
    setSending(true);
    setAnswer(undefined);
    let result: Answer;
    try {
      const response = await fetch("/api/lead", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...sent,
          site_key: siteKey,
          form_id: formId,
          "cf-turnstile-response": token,
        }),
      });
      result = (await response.json()) as Answer;
    } catch {
      result = { status: "unknown", error: "no_answer" };
    }
    if (result.status === "recorded" || result.status === "already_recorded") {
      const allowed = result.meta_pixel_allowed === true;
      capture.leadAccepted(form, { eventId, metaPixelAllowed: allowed });
      if (pixelStub && allowed) fireStubPixel(eventId);
    }
    setAnswer(result);
    setSending(false);
    setRound((n) => n + 1);
  }

  /** Fill the fields this form has, then submit it as the visitor's own press of Send would. */
  function generate(form: HTMLFormElement) {
    for (const [name, value] of Object.entries(testLead())) {
      const field = form.elements.namedItem(name);
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        field.value = value;
      }
    }
    form.requestSubmit();
  }

  return (
    <>
      <form method="post" data-llp-form={formId} onSubmit={submit} className="lead">
        <p className="notice">
          Demo only. Use made-up details: an <code>@example.com</code> address and, if any, a phone
          number from <code>+1 201-555-0100</code> to <code>0199</code>.
        </p>
        <label>
          First name
          <input name="first_name" required maxLength={100} autoComplete="off" />
        </label>
        <label>
          Last name
          <input name="last_name" maxLength={100} autoComplete="off" />
        </label>
        <label>
          Email
          <input name="email" type="email" required maxLength={254} autoComplete="off" />
        </label>
        <label>
          Phone (optional)
          <input name="phone" type="tel" maxLength={40} autoComplete="off" />
        </label>
        {!sensitive && (
          <>
            <label>
              Company
              <input name="company" maxLength={200} autoComplete="off" />
            </label>
            <label>
              What do you need?
              <textarea name="message" rows={3} maxLength={2000} />
            </label>
          </>
        )}
        <Turnstile
          siteKey={props.turnstileSiteKey}
          round={round}
          onToken={(value, why) => {
            setToken(value);
            setProblem(why);
          }}
        />
        <button type="submit" disabled={!capture || !token || sending}>
          {sending ? "Sending…" : (props.button ?? "Send")}
        </button>
        {props.generator && (
          <button
            type="button"
            disabled={!capture || !token || sending}
            onClick={(event) => {
              const { form } = event.currentTarget;
              if (form) generate(form);
            }}
          >
            Generate a test lead
          </button>
        )}
        {problem && <p role="alert">{problem}</p>}
      </form>
      {answer && <Result answer={answer} />}
    </>
  );
}

function Result({ answer }: { answer: Answer }) {
  return (
    <section role="status" data-status={answer.status} data-event-id={answer.event_id}>
      {(answer.status === "recorded" || answer.status === "already_recorded") && (
        <>
          <h2>Received</h2>
          <p>
            Recorded with event ID <code>{answer.event_id}</code>.{" "}
            {answer.hubspot ? HUBSPOT_TEXT[answer.hubspot] : ""}
          </p>
        </>
      )}
      {answer.status === "pixel_only" && (
        <>
          <h2>Thank you</h2>
          <p>(This broken install only fired a browser pixel. No server was told.)</p>
        </>
      )}
      {answer.status === "rejected" && (
        <p>
          Not accepted: <code>{answer.error}</code>
          {answer.fields ? ` (${answer.fields.join(", ")})` : ""}
          {answer.error_codes ? ` (${answer.error_codes.join(", ")})` : ""}
        </p>
      )}
      {answer.status === "unknown" && (
        <p>
          No usable answer, so it is unknown whether this was recorded. Sending again is safe: it
          keeps the same event ID.
        </p>
      )}
      {answer.status === "daily_cap" && (
        <>
          <h2>Today's live submissions are used up</h2>
          <p>
            This demo accepts {answer.daily_cap} live leads a day. Nothing was stored. Below is a
            run recorded earlier, not yours:
          </p>
          <pre>{JSON.stringify(answer.recorded_run, null, 2)}</pre>
        </>
      )}
    </section>
  );
}
