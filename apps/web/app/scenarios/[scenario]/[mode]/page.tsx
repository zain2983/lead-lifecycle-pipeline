import { notFound } from "next/navigation";
import { CaptureProvider } from "../../../../components/demo/capture-provider.tsx";
import { LateSpa } from "../../../../components/demo/late-spa.tsx";
import { LeadForm } from "../../../../components/demo/lead-form.tsx";
import { TypeformEmbed } from "../../../../components/demo/typeform-embed.tsx";
import { demoConfig } from "../../../../lib/sites/config.ts";
import { findScenario } from "../../../../lib/sites/scenarios.ts";

export const dynamic = "force-dynamic";

export default async function ScenarioPage({
  params,
}: {
  params: Promise<{ scenario: string; mode: string }>;
}) {
  const { scenario: name, mode: wanted } = await params;
  const found = findScenario(name, wanted);
  if (!found) notFound();
  const { scenario, mode } = found;
  const broken = mode === "broken";
  const config = demoConfig();
  const options = {
    siteKey: "saas",
    linkedHosts: config.linkedHosts,
    ...(broken ? scenario.install : {}),
  };
  const heading = (
    <>
      <p className="notice">A broken-install scenario on a fictional business.</p>
      <h1>
        {scenario.title}: {mode}
      </h1>
      <p>{scenario[mode]}</p>
    </>
  );

  if (found.name === "late-tracking") {
    return (
      <main className="demo">
        {heading}
        <LateSpa options={options} turnstileSiteKey={config.turnstileSiteKey} />
      </main>
    );
  }
  return (
    <main className="demo">
      <CaptureProvider options={options}>
        {heading}
        {found.name === "second-domain" ? (
          <p>
            <a href={`${config.bookingOrigin}/scenarios/second-domain/${mode}/book`}>Book a demo</a>
          </p>
        ) : found.name === "typeform" ? (
          <TypeformEmbed marked={!broken} />
        ) : (
          <LeadForm
            siteKey="saas"
            formId="scenario"
            turnstileSiteKey={config.turnstileSiteKey}
            submitMode={broken ? scenario.submitMode : "capture"}
            pixelStub={found.name === "pixel"}
          />
        )}
      </CaptureProvider>
    </main>
  );
}
