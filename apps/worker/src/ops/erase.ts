import { parseArgs } from "node:util";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { purgeLeadPii } from "@repo/crm-hubspot";
import { createPrismaClient, type Prisma, type PrismaClient } from "@repo/db";

export const ERASE_USAGE = `usage: pnpm ops erase (--lead <uuid> | --portal <id> --contact <id>) [--apply]

  erase          delete one person's data from this database: the same purge a HubSpot privacy deletion
                 runs (form text, hashes, session identifiers, agent text, job outputs). Rows stay, without
                 personal data, so counts still reconcile. Without --apply it only says what it would do.
                 It does not delete anything in HubSpot, Meta, Google or Sim.`;

/** What a person must still delete by hand. */
export const NOT_COVERED =
  "Not covered: the HubSpot contact, anything already sent to an ad platform, and Sim's own logs.";

export type EraseTarget = { leadId: string } | { portalId: bigint; contactId: bigint };

export function parseEraseArgs(argv: readonly string[]): { target: EraseTarget; apply: boolean } {
  const { values } = parseArgs({
    args: argv.filter((a) => a !== "--"),
    options: {
      lead: { type: "string" },
      portal: { type: "string" },
      contact: { type: "string" },
      apply: { type: "boolean" },
    },
    strict: true,
  });
  const apply = values.apply ?? false;
  const { lead, portal, contact } = values;
  if (lead && !portal && !contact && /^[0-9a-f-]{36}$/i.test(lead)) {
    return { target: { leadId: lead }, apply };
  }
  if (!lead && /^\d+$/.test(portal ?? "") && /^\d+$/.test(contact ?? "")) {
    return {
      target: { portalId: BigInt(portal as string), contactId: BigInt(contact as string) },
      apply,
    };
  }
  throw new Error(`name one lead, or one portal and contact\n\n${ERASE_USAGE}`);
}

export interface EraseResult {
  /** The lead rows concerned, purged or about to be. */
  leadIds: string[];
  alreadyPurged: string[];
  applied: boolean;
}

/**
 * A web-form lead that never got a contact ID, and whose person has no lead that did: there is no contact to
 * purge by, so its own columns are cleared. The database trigger removes its hashes and session
 * identifiers.
 */
async function purgeUnlinked(tx: Prisma.TransactionClient, leadId: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE lead SET email = NULL, first_name = NULL, last_name = NULL, phone = NULL,
      company_name = NULL, job_title = NULL, message = NULL, submission = NULL,
      pii_purged_at = now(), updated_at = now()
    WHERE id = ${leadId}::uuid AND pii_purged_at IS NULL`;
  await tx.$executeRaw`
    UPDATE correction_item SET result = result #- '{confirmation,note}', updated_at = now()
    WHERE result #> '{confirmation,note}' IS NOT NULL
      AND conversion_event_id IN (SELECT id FROM conversion_event WHERE lead_id = ${leadId}::uuid)`;
  const [found] = await tx.$queryRaw<{ present: boolean }[]>`
    SELECT to_regclass('pgboss.job') IS NOT NULL AS present`;
  if (found?.present) {
    await tx.$executeRaw`
      UPDATE pgboss.job SET output = NULL, source_output = NULL
      WHERE data->>'leadId' = ${leadId} AND (output IS NOT NULL OR source_output IS NOT NULL)`;
  }
}

/** Every lead row of the same person on the same HubSpot portal. */
export async function samePerson(prisma: PrismaClient, target: EraseTarget) {
  const select = {
    id: true,
    email: true,
    siteId: true,
    hubspotPortalId: true,
    hubspotTargetPortalId: true,
    hubspotContactId: true,
    piiPurgedAt: true,
    submittedAt: true,
  } as const;
  const first =
    "leadId" in target
      ? await prisma.lead.findUnique({ where: { id: target.leadId }, select })
      : await prisma.lead.findUnique({
          where: {
            hubspotPortalId_hubspotContactId: {
              hubspotPortalId: target.portalId,
              hubspotContactId: target.contactId,
            },
          },
          select,
        });
  if (!first) return [];
  const portal = first.hubspotPortalId ?? first.hubspotTargetPortalId;
  if (!first.email) return [first];
  const others = await prisma.lead.findMany({
    where: {
      email: first.email,
      id: { not: first.id },
      ...(portal === null
        ? { siteId: first.siteId }
        : { OR: [{ hubspotPortalId: portal }, { hubspotTargetPortalId: portal }] }),
    },
    select,
  });
  return [first, ...others];
}

export async function erase(
  prisma: PrismaClient,
  target: EraseTarget,
  apply: boolean,
): Promise<EraseResult> {
  const leads = await samePerson(prisma, target);
  const result: EraseResult = {
    leadIds: leads.map((l) => l.id),
    alreadyPurged: leads.filter((l) => l.piiPurgedAt).map((l) => l.id),
    applied: apply,
  };
  if (!apply) return result;
  await prisma.$transaction(
    async (tx) => {
      // Contacts first: their purge also takes the unlinked submissions of the same email.
      for (const lead of leads) {
        if (lead.hubspotPortalId !== null && lead.hubspotContactId !== null) {
          await purgeLeadPii(tx, lead.hubspotPortalId, lead.hubspotContactId);
        }
      }
      for (const lead of leads) {
        if (lead.hubspotContactId === null) await purgeUnlinked(tx, lead.id);
      }
      // A contact with no lead here may still have job outputs.
      if (leads.length === 0 && "contactId" in target) {
        await purgeLeadPii(tx, target.portalId, target.contactId);
      }
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
  return result;
}

export async function runErase(args: ReturnType<typeof parseEraseArgs>): Promise<boolean> {
  loadRootEnvFile();
  const prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  try {
    const result = await erase(prisma, args.target, args.apply);
    console.log(JSON.stringify(result));
    console.log(args.apply ? "Erased." : "Dry run: nothing changed. Add --apply to erase.");
    console.log(NOT_COVERED);
    return result.leadIds.length > 0 || args.apply;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    await prisma.$disconnect();
  }
}
