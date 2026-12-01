import { parseArgs } from "node:util";
import { purgeTicketPii } from "@repo/agent-runtime/store";
import { errorText, loadEnv, logLine } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { purgeLeadPii } from "@repo/crm-hubspot";
import { createPrismaClient, type Prisma, type PrismaClient } from "@repo/db";

export const ERASE_USAGE = `usage: pnpm ops erase (--lead <uuid> | --portal <id> --contact <id> | --ticket <T-id>) [--apply]

  erase          delete one person's data from this database: the same purge a HubSpot privacy deletion
                 runs (form text, hashes, session identifiers, agent text, job outputs). Rows stay, without
                 personal data, so counts still reconcile. Without --apply it only says what it would do.
                 With --ticket: the agent's text about one helpdesk ticket (run output, approval text).
                 It does not delete anything in HubSpot, Meta, Google, Sim or the helpdesk.`;

/** What a person must still delete by hand. */
export const NOT_COVERED =
  "Not covered: the HubSpot contact, anything already sent to an ad platform, and Sim's own logs.";
export const TICKET_NOT_COVERED =
  "Not covered: the helpdesk's own ticket, and Sim's logs and paused-run snapshots.";

export type LeadTarget = { leadId: string } | { portalId: bigint; contactId: bigint };
export type EraseTarget = LeadTarget | { ticketRef: string };

export function parseEraseArgs(argv: readonly string[]): { target: EraseTarget; apply: boolean } {
  const { values } = parseArgs({
    args: argv.filter((a) => a !== "--"),
    options: {
      lead: { type: "string" },
      portal: { type: "string" },
      contact: { type: "string" },
      ticket: { type: "string" },
      apply: { type: "boolean" },
    },
    strict: true,
  });
  const apply = values.apply ?? false;
  const { lead, portal, contact, ticket } = values;
  if (ticket !== undefined) {
    if (!lead && !portal && !contact && /^T-[A-Za-z0-9-]{1,40}$/.test(ticket)) {
      return { target: { ticketRef: ticket }, apply };
    }
  } else if (lead && !portal && !contact && /^[0-9a-f-]{36}$/i.test(lead)) {
    return { target: { leadId: lead }, apply };
  }
  if (!ticket && !lead && /^\d+$/.test(portal ?? "") && /^\d+$/.test(contact ?? "")) {
    return {
      target: { portalId: BigInt(portal as string), contactId: BigInt(contact as string) },
      apply,
    };
  }
  throw new Error(`name one lead, one portal and contact, or one ticket\n\n${ERASE_USAGE}`);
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
export async function samePerson(prisma: PrismaClient, target: LeadTarget) {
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
  target: LeadTarget,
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

export interface TicketEraseResult {
  /** The ticket's subject row, empty when this database has no such ticket. */
  ticketIds: string[];
  alreadyPurged: string[];
  applied: boolean;
}

export async function eraseTicket(
  prisma: PrismaClient,
  ref: string,
  apply: boolean,
): Promise<TicketEraseResult> {
  const found = await prisma.ticketSubject.findUnique({ where: { ref } });
  if (found && apply) {
    await prisma.$transaction((tx) => purgeTicketPii(tx, found.id), {
      timeout: 30_000,
      maxWait: 10_000,
    });
  }
  return {
    ticketIds: found ? [found.id] : [],
    alreadyPurged: found?.piiPurgedAt ? [found.id] : [],
    applied: apply,
  };
}

export async function runErase(args: ReturnType<typeof parseEraseArgs>): Promise<boolean> {
  loadRootEnvFile();
  const prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  try {
    const { target, apply } = args;
    const ticket = "ticketRef" in target;
    const result = ticket
      ? await eraseTicket(prisma, target.ticketRef, apply)
      : await erase(prisma, target, apply);
    console.log(logLine({ ...result }));
    console.log(apply ? "Erased." : "Dry run: nothing changed. Add --apply to erase.");
    console.log(ticket ? TICKET_NOT_COVERED : NOT_COVERED);
    const found = "ticketIds" in result ? result.ticketIds : result.leadIds;
    // A ticket ref that matches nothing is an error, applied or not.
    return found.length > 0 || (apply && !ticket);
  } catch (error) {
    console.error(errorText(error));
    return false;
  } finally {
    await prisma.$disconnect();
  }
}
