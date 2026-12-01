"use client";

import { useEffect } from "react";
import { useCapture } from "./capture-provider.tsx";

/** The form ID the broken-install scenario's stand-in uses. The browser tests map it to a demo site. */
export const SCENARIO_TYPEFORM_ID = "FixtureScenario";

const SCRIPT = "/fake-typeform/embed.js";
const ON_SUBMIT = "llpTypeformSubmitted";

type Callbacks = { [ON_SUBMIT]?: (event: { formId: string }) => void; tf?: { load?: () => void } };

/**
 * The install snippet of an embedded Typeform (docs/typeform.md), against a local stand-in for Typeform's
 * script. `marked` false is the broken install: capture is never told to fill the hidden fields.
 */
export function TypeformEmbed({ marked }: { marked: boolean }) {
  const capture = useCapture();

  useEffect(() => {
    if (!capture) return;
    // Loaded after capture has started, so the hidden fields are there when the frame is built.
    const callbacks = window as unknown as Callbacks;
    callbacks[ON_SUBMIT] = ({ formId }) => capture.embedSubmitted(formId);
    if (document.querySelector(`script[src="${SCRIPT}"]`)) {
      callbacks.tf?.load?.();
      return;
    }
    const script = document.createElement("script");
    script.src = SCRIPT;
    document.body.append(script);
  }, [capture]);

  return (
    <div
      data-tf-widget={SCENARIO_TYPEFORM_ID}
      data-tf-on-submit={ON_SUBMIT}
      data-llp-form={marked ? "scenario" : undefined}
    />
  );
}
