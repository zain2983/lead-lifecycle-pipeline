import {
  ensureContactProperties,
  HUBSPOT_API_VERSION,
  HubSpotApiError,
  type HubSpotClient,
  HubSpotOutcomeUnknownError,
  PROPERTY_GROUP,
  type PropertyDefinition,
  SIMULATED_TRIAGE,
  TRIAGE_SOURCE_PROPERTY,
} from "@repo/crm-hubspot";
import { demoLeads, planSales, type SalesPlan, type SalesStep } from "@repo/synthetic";

/**
 * `pnpm scenario sales`: plays the sales team in the `demo` HubSpot test account. It touches only the
 * seeded synthetic contacts, read by their reserved-domain emails, and prints fixture keys and record IDs,
 * never emails.
 *
 * Two credentials (docs/signal-design.md, section 6): the sales writes use the simulator's own service key
 * where there is one; `--simulate-triage` uses the integration key and marks the label
 * `simulated_triage`. Without a key of its own, the sales writes don't count as sales outcomes.
 * Deals are read with the key that writes them: the `demo` account's integration key has no deal scopes
 * (403 `MISSING_SCOPES` on deals and deal pipelines, 2026-12-03).
 */
export const TRIAGE_SOURCE_DEFINITION: PropertyDefinition = {
  name: TRIAGE_SOURCE_PROPERTY,
  label: "Triage source",
  description: "simulated_triage: the label was set by the sales simulator, where no agent runs.",
  type: "string",
  fieldType: "text",
  groupName: PROPERTY_GROUP.name,
  formField: false,
  hidden: false,
  options: [],
};

export const DEAL_START_STAGE = "appointmentscheduled";
export const CLOSED_WON = "closedwon";
/** HubSpot's association type from a deal to a contact. */
const DEAL_TO_CONTACT = 3;

export interface SalesOptions {
  days: number;
  seed: number;
  /** At most this many contacts are written to. */
  limit: number;
  simulateTriage: boolean;
  dryRun: boolean;
  /** The "Meeting showed" stage ID; null: that step is skipped. */
  showedStageId: string | null;
}

export interface SalesDeps {
  /** Contact reads, and the simulated triage writes. */
  integration: HubSpotClient;
  /** The sales writes, and the deal and deal-pipeline reads. */
  sales: HubSpotClient;
  log: (line: string) => void;
}

export interface SalesSummary {
  candidates: number;
  triaged: number;
  planned: number;
  written: number;
  failed: number;
  unknown: number;
}

interface Contact {
  id: string;
  key: string;
  disposition: string | null;
  lifecycleStage: string | null;
}

const OBJECTS = `/crm/objects/${HUBSPOT_API_VERSION}`;
const DEAL_PIPELINES = `/crm/pipelines/${HUBSPOT_API_VERSION}/0-3`;
const scrub = (text: string) => text.replace(/[\w.+-]+@([\w-]+\.[\w.-]+)/g, "<redacted>@$1");

function describe(error: unknown): string {
  if (error instanceof HubSpotApiError) return `${error.status} ${scrub(error.body)}`;
  return scrub(error instanceof Error ? error.message : String(error));
}

async function readContacts(client: HubSpotClient, seed: number): Promise<Contact[]> {
  const leads = demoLeads(seed);
  const { body } = await client.request<{
    results?: { id: string; properties: Record<string, string | null> }[];
  }>({
    method: "POST",
    path: `${OBJECTS}/contacts/batch/read`,
    idempotentRead: true,
    body: {
      idProperty: "email",
      properties: ["email", "fixture_key", "triage_disposition", "lifecyclestage"],
      propertiesWithHistory: [],
      inputs: leads.map((lead) => ({ id: lead.person.email })),
    },
  });
  const keys = new Set(leads.map((lead) => lead.key));
  return (body.results ?? [])
    .flatMap((result) => {
      const key = result.properties.fixture_key;
      // Only a contact that carries the synthetic record's own key.
      if (!key || !keys.has(key)) return [];
      return [
        {
          id: result.id,
          key,
          disposition: result.properties.triage_disposition || null,
          lifecycleStage: result.properties.lifecyclestage || null,
        },
      ];
    })
    .sort((a, b) => a.key.localeCompare(b.key));
}

export interface DealPipeline {
  id: string;
  label: string;
  /** Its active stages' IDs. */
  stageIds: string[];
}

/** No active deal pipeline in the account has `DEAL_START_STAGE`. */
export class NoDealPipelineError extends Error {
  override name = "NoDealPipelineError";
}

/**
 * The account's deal pipeline that has `DEAL_START_STAGE`, read from HubSpot, not hard-coded
 * (https://developers.hubspot.com/docs/api-reference/latest/crm/pipelines/guide, "Retrieve pipelines").
 * The deals guide says a deal with no `pipeline` goes in the default one, but the `demo` account refused
 * such a deal with 400 "required properties missing: [pipeline]" (2026-12-03), so every new deal names it.
 */
export async function findDealPipeline(client: HubSpotClient): Promise<DealPipeline> {
  const { body } = await client.request<{
    results?: {
      id: string;
      label?: string;
      displayOrder?: number;
      archived?: boolean;
      stages?: { id: string; archived?: boolean }[];
    }[];
  }>({ method: "GET", path: DEAL_PIPELINES });
  const found = (body.results ?? [])
    .filter((pipeline) => !pipeline.archived)
    .map((pipeline) => ({
      id: pipeline.id,
      label: pipeline.label ?? pipeline.id,
      order: pipeline.displayOrder ?? 0,
      stageIds: (pipeline.stages ?? []).filter((stage) => !stage.archived).map((stage) => stage.id),
    }))
    .filter((pipeline) => pipeline.stageIds.includes(DEAL_START_STAGE))
    .sort((a, b) => a.order - b.order)[0];
  if (!found) {
    throw new NoDealPipelineError(
      `no active deal pipeline in this account has the stage ${DEAL_START_STAGE}`,
    );
  }
  return { id: found.id, label: found.label, stageIds: found.stageIds };
}

/** The latest source HubSpot recorded for a property: what a webhook's change would carry. */
async function latestSource(client: HubSpotClient, path: string, property: string) {
  const { body } = await client.request<{
    propertiesWithHistory?: Record<string, { sourceType?: string; sourceId?: string }[]>;
  }>({ method: "GET", path: `${path}?propertiesWithHistory=${property}` });
  const latest = body.propertiesWithHistory?.[property]?.[0];
  return latest
    ? `sourceType ${latest.sourceType ?? "-"}, sourceId ${latest.sourceId ?? "-"}`
    : "no history returned";
}

export async function runSales(deps: SalesDeps, options: SalesOptions): Promise<SalesSummary> {
  const { integration, sales, log } = deps;
  const summary: SalesSummary = {
    candidates: 0,
    triaged: 0,
    planned: 0,
    written: 0,
    failed: 0,
    unknown: 0,
  };
  const records = new Map(demoLeads(options.seed).map((lead) => [lead.key, lead]));
  const contacts = await readContacts(integration, options.seed);
  summary.candidates = contacts.length;
  log(`read      ${contacts.length} seeded contacts (seed ${options.seed})`);

  const fail = (what: string, error: unknown) => {
    const unknown = error instanceof HubSpotOutcomeUnknownError;
    summary[unknown ? "unknown" : "failed"]++;
    log(`${unknown ? "unknown " : "failed  "}  ${what}\n          ${describe(error)}`);
  };
  /** One write; false when it didn't surely happen. */
  const write = async (what: string, send: () => Promise<unknown>) => {
    if (options.dryRun) {
      log(`dry run   would ${what}`);
      return true;
    }
    try {
      await send();
      summary.written++;
      log(`written   ${what}`);
      return true;
    } catch (error) {
      fail(what, error);
      return false;
    }
  };

  const planFor = (contact: Contact, disposition: string | null): SalesPlan =>
    planSales(
      {
        key: contact.key,
        disposition,
        lifecycleStage: contact.lifecycleStage,
        outcome: records.get(contact.key)?.intended.salesOutcome ?? null,
      },
      options.days,
      options.seed,
    );

  // Which contacts this run writes to: those with a sales step due (counting the label simulated triage
  // would give), in key order, up to the limit.
  const chosen: { contact: Contact; triage: string | null; plan: SalesPlan }[] = [];
  for (const contact of contacts) {
    if (chosen.length >= options.limit) break;
    const triage =
      options.simulateTriage && !contact.disposition
        ? (records.get(contact.key)?.intended.triageDisposition ?? null)
        : null;
    const plan = planFor(contact, contact.disposition ?? triage);
    if (plan.due.length > 0) chosen.push({ contact, triage, plan });
  }
  summary.planned = chosen.length;
  log(
    `plan      ${chosen.length} contacts have a step due within ${options.days} days (limit ${options.limit})`,
  );

  if (chosen.some((c) => c.triage) && !options.dryRun) {
    const results = await ensureContactProperties(integration, {
      definitions: [TRIAGE_SOURCE_DEFINITION],
    });
    for (const r of results) {
      log(`property  ${r.name}: ${r.action}${r.error ? ` ${scrub(r.error)}` : ""}`);
    }
  }

  let pipeline: DealPipeline | undefined;
  /** Read once per run, when the first deal is to be made (a read, so a dry run does it too). */
  const dealPipeline = async (): Promise<DealPipeline> => {
    if (pipeline) return pipeline;
    const found = await findDealPipeline(sales);
    log(`pipeline  new deals go in "${found.label}" (${found.id})`);
    const missing = [options.showedStageId, CLOSED_WON].filter(
      (id): id is string => id !== null && !found.stageIds.includes(id),
    );
    if (missing.length > 0) {
      log(
        `warning   pipeline ${found.id} has no stage ${missing.join(", ")}: moving a deal there will fail`,
      );
    }
    pipeline = found;
    return found;
  };

  let dealsRefused = false;
  for (const { contact, triage, plan } of chosen) {
    const who = `${contact.key} (contact ${contact.id})`;
    const path = `${OBJECTS}/contacts/${contact.id}`;
    if (triage) {
      const ok = await write(`${who}: triage_disposition = ${triage}, ${SIMULATED_TRIAGE}`, () =>
        integration.request({
          method: "PATCH",
          path,
          body: {
            properties: { triage_disposition: triage, [TRIAGE_SOURCE_PROPERTY]: SIMULATED_TRIAGE },
          },
        }),
      );
      if (!ok) continue;
      summary.triaged++;
    }
    const days = (step: SalesStep) => `day ${plan.lagDays[step]}`;
    if (plan.due.includes("sql_accepted")) {
      const ok = await write(
        `${who}: lifecyclestage = salesqualifiedlead (${days("sql_accepted")})`,
        () =>
          sales.request({
            method: "PATCH",
            path,
            body: { properties: { lifecyclestage: "salesqualifiedlead" } },
          }),
      );
      if (!ok) continue;
      if (!options.dryRun) {
        try {
          log(`history   ${who}: ${await latestSource(integration, path, "lifecyclestage")}`);
        } catch (error) {
          log(`history   ${who}: ${describe(error)}`);
        }
      }
    }
    const stages = (["showed", "closed_won"] as const).filter((step) => plan.due.includes(step));
    if (stages.length === 0 || dealsRefused) continue;
    try {
      await moveDeal(deps, options, contact, plan, stages, write, dealPipeline);
    } catch (error) {
      fail(`${who}: deal steps ${stages.join(", ")}`, error);
      // A missing scope or a missing pipeline fails the same way for every contact: say it once.
      if (
        (error instanceof HubSpotApiError && error.status === 403) ||
        error instanceof NoDealPipelineError
      ) {
        dealsRefused = true;
      }
    }
  }
  log(
    `summary   candidates ${summary.candidates}, planned ${summary.planned}, triaged ${summary.triaged}, ` +
      `written ${summary.written}, failed ${summary.failed}, unknown ${summary.unknown}`,
  );
  return summary;
}

/** Find the contact's synthetic deal, or make it, and move it forward. */
async function moveDeal(
  { sales, log }: SalesDeps,
  options: SalesOptions,
  contact: Contact,
  plan: SalesPlan,
  stages: readonly ("showed" | "closed_won")[],
  write: (what: string, send: () => Promise<unknown>) => Promise<boolean>,
  dealPipeline: () => Promise<DealPipeline>,
): Promise<void> {
  const who = `${contact.key} (contact ${contact.id})`;
  const dealname = `synthetic deal ${contact.key}`;
  const { body } = await sales.request<{
    associations?: { deals?: { results?: { id: string }[] } };
  }>({ method: "GET", path: `${OBJECTS}/contacts/${contact.id}?associations=deals` });
  let deal: { id: string; stage: string | null } | undefined;
  for (const id of new Set((body.associations?.deals?.results ?? []).map((r) => r.id))) {
    const found = await sales.request<{ properties: Record<string, string | null> }>({
      method: "GET",
      path: `${OBJECTS}/0-3/${id}?properties=dealname,dealstage`,
    });
    if (found.body.properties.dealname === dealname) {
      deal = { id, stage: found.body.properties.dealstage ?? null };
      break;
    }
  }
  if (!deal) {
    let id = "(new)";
    const { id: pipelineId } = await dealPipeline();
    const what = `${who}: create "${dealname}" in ${DEAL_START_STAGE} (pipeline ${pipelineId})`;
    const ok = await write(what, async () => {
      const made = await sales.request<{ id: string }>({
        method: "POST",
        path: `${OBJECTS}/0-3`,
        body: {
          properties: {
            dealname,
            pipeline: pipelineId,
            dealstage: DEAL_START_STAGE,
            ...(plan.wonAmount === null ? {} : { amount: String(plan.wonAmount) }),
          },
          associations: [
            {
              to: { id: contact.id },
              types: [
                { associationCategory: "HUBSPOT_DEFINED", associationTypeId: DEAL_TO_CONTACT },
              ],
            },
          ],
        },
      });
      id = made.body.id;
    });
    if (!ok) return;
    deal = { id, stage: DEAL_START_STAGE };
  }
  // Forward only: a won deal stays won.
  if (deal.stage === CLOSED_WON) return;
  for (const step of stages) {
    const stage = step === "showed" ? options.showedStageId : CLOSED_WON;
    if (!stage) {
      log(`skipped   ${who}: showed (no "Meeting showed" stage ID in HUBSPOT_SHOWED_STAGE_IDS)`);
      continue;
    }
    if (deal.stage === stage) continue;
    const id = deal.id;
    const ok = await write(
      `${who}: deal ${id} dealstage = ${step} (day ${plan.lagDays[step]})`,
      () =>
        sales.request({
          method: "PATCH",
          path: `${OBJECTS}/0-3/${id}`,
          body: { properties: { dealstage: stage } },
        }),
    );
    if (!ok) return;
  }
}
