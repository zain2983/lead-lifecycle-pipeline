import { SITES } from "@repo/synthetic";
import { notFound } from "next/navigation";
import { CaptureProvider } from "../../../../components/demo/capture-provider.tsx";
import { LeadForm } from "../../../../components/demo/lead-form.tsx";
import { SiteFooter } from "../../../../components/site-footer.tsx";
import { gtmOption } from "../../../../lib/gtm.ts";
import { demoConfig } from "../../../../lib/sites/config.ts";
import { SITE_COPY } from "../../../../lib/sites/copy.ts";

export const dynamic = "force-dynamic";

/** The booking page, served on the second domain and reached through a decorated link. */
export default async function Booking({ params }: { params: Promise<{ site: string }> }) {
  const { site: key } = await params;
  const site = SITES.find((s) => s.demoSite && s.key === key);
  const copy = SITE_COPY[key];
  if (!site || !copy) notFound();
  const config = demoConfig();
  return (
    <main className="demo" data-site={site.key}>
      <CaptureProvider options={{ siteKey: site.key, ...gtmOption(site, config) }}>
        <div className="demo-top">
          <div className="bar">
            <span className="demo-logo">
              <i aria-hidden="true" />
              {site.name}
            </span>
            <p className="notice">A fictional business. Nothing here is a real service.</p>
          </div>
        </div>
        <div className="inner single">
          <div className="panel">
            <h1>{site.name}: booking</h1>
            <p>{copy.bookingIntro}</p>
            <LeadForm
              siteKey={site.key}
              formId="booking"
              sensitive={site.sensitive}
              turnstileSiteKey={config.turnstileSiteKey}
              button="Request a time"
              generator
            />
          </div>
        </div>
      </CaptureProvider>
      <SiteFooter />
    </main>
  );
}
