import { notFound } from "next/navigation";
import { CaptureProvider } from "../../../../../components/demo/capture-provider.tsx";
import { LeadForm } from "../../../../../components/demo/lead-form.tsx";
import { demoConfig } from "../../../../../lib/sites/config.ts";
import { findScenario } from "../../../../../lib/sites/scenarios.ts";

export const dynamic = "force-dynamic";

/** The second domain of the link-decoration scenario. It is installed correctly in both modes. */
export default async function ScenarioBooking({
  params,
}: {
  params: Promise<{ scenario: string; mode: string }>;
}) {
  const { scenario, mode } = await params;
  if (scenario !== "second-domain" || !findScenario(scenario, mode)) notFound();
  const config = demoConfig();
  return (
    <main className="demo">
      <CaptureProvider options={{ siteKey: "saas" }}>
        <p className="notice">A broken-install scenario on a fictional business.</p>
        <h1>Booking</h1>
        <LeadForm
          siteKey="saas"
          formId="booking"
          turnstileSiteKey={config.turnstileSiteKey}
          button="Request a time"
        />
      </CaptureProvider>
    </main>
  );
}
