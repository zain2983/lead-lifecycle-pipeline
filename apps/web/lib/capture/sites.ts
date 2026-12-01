import type { PrismaClient, Site } from "@repo/db";
import { SITES, siteRoutingConfig } from "@repo/synthetic";

/** The sites that have pages: the keys `/api/collect` and `/api/lead` accept. */
export const DEMO_SITE_KEYS = SITES.filter((site) => site.demoSite).map((site) => site.key);

/** The `site` row of a demo site, made on first use from the fictional catalogue. */
export async function ensureDemoSite(prisma: PrismaClient, siteKey: string): Promise<Site> {
  const found = await prisma.site.findUnique({ where: { key: siteKey } });
  if (found) return found;
  const catalogue = SITES.find((site) => site.demoSite && site.key === siteKey);
  if (!catalogue) throw new Error(`not a demo site: ${siteKey}`);
  const { key, name, domain, vertical, timeZone, sensitive } = catalogue;
  // ON CONFLICT DO NOTHING, then read: two first requests may arrive together.
  await prisma.site.createMany({
    data: [
      { key, name, domain, vertical, timeZone, sensitive, routingConfig: siteRoutingConfig(key) },
    ],
    skipDuplicates: true,
  });
  return prisma.site.findUniqueOrThrow({ where: { key } });
}
