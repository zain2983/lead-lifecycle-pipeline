"use client";

import { useEffect, useState } from "react";
import { CaptureProvider, type InstallOptions } from "./capture-provider.tsx";
import { LeadForm } from "./lead-form.tsx";

/**
 * A single-page app whose router "cleans up" the address on boot and only then loads tracking, and whose
 * form appears on a later route.
 */
export function LateSpa({
  options,
  turnstileSiteKey,
}: {
  options: InstallOptions;
  turnstileSiteKey: string | null;
}) {
  const [booted, setBooted] = useState(false);
  const [view, setView] = useState<"home" | "request">("home");

  useEffect(() => {
    window.history.replaceState(null, "", window.location.pathname);
    setBooted(true);
  }, []);

  if (!booted) return <p>Loading…</p>;
  return (
    <CaptureProvider options={options}>
      {view === "home" ? (
        <button
          type="button"
          onClick={() => {
            window.history.pushState(null, "", `${window.location.pathname}#request`);
            setView("request");
          }}
        >
          Request a demo
        </button>
      ) : (
        <LeadForm siteKey={options.siteKey} formId="spa" turnstileSiteKey={turnstileSiteKey} />
      )}
    </CaptureProvider>
  );
}
