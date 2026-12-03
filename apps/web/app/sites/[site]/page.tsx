import { SITES } from "@repo/synthetic";
import { notFound } from "next/navigation";
import { CaptureProvider } from "../../../components/demo/capture-provider.tsx";
import { LeadForm } from "../../../components/demo/lead-form.tsx";
import { SiteFooter } from "../../../components/site-footer.tsx";
import { gtmOption } from "../../../lib/gtm.ts";
import { demoConfig } from "../../../lib/sites/config.ts";
import { SITE_COPY } from "../../../lib/sites/copy.ts";

export const dynamic = "force-dynamic";

export default async function DemoSite({ params }: { params: Promise<{ site: string }> }) {
  const { site: key } = await params;
  const site = SITES.find((s) => s.demoSite && s.key === key);
  const copy = SITE_COPY[key];
  if (!site || !copy) notFound();
  const config = demoConfig();
  return (
    <main className="demo">
      <CaptureProvider
        options={{ siteKey: site.key, linkedHosts: config.linkedHosts, ...gtmOption(site, config) }}
      >
        <p className="notice">A fictional business. Nothing here is a real service.</p>
        <h1>{site.name}</h1>
        <p>{copy.intro}</p>
        <p>
          <a className="tap" href={`${config.bookingOrigin}/sites/${site.key}/book`}>
            {copy.bookingLink}
          </a>
        </p>
        <h2>{copy.formTitle}</h2>
        <LeadForm
          siteKey={site.key}
          formId="contact"
          sensitive={site.sensitive}
          turnstileSiteKey={config.turnstileSiteKey}
          generator
        />
      </CaptureProvider>
      <SiteFooter />
    </main>
  );
}
