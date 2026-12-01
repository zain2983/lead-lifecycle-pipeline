import type { GoHighLevelConfig, GoHighLevelReader } from "@repo/crm-gohighlevel";
import type { HubSpotClient } from "@repo/crm-hubspot";
import type { SalesforceConfig, SalesforceRecordReader } from "@repo/crm-salesforce";
import type { PrismaClient } from "@repo/db";
import type { DataManagerClient } from "@repo/dest-google-datamanager";
import type { MetaClient } from "@repo/dest-meta-capi";
import type { MicrosoftAdsClient } from "@repo/dest-microsoft-ads";
import type { TikTokClient } from "@repo/dest-tiktok-events";
import type { DeliveryJobData } from "./jobs.ts";

export interface GoogleDelivery {
  client: DataManagerClient;
  loginAccountId: string;
  operatingAccountId: string;
  /** Conversion action name (`synthetic_sql_accepted`) → its ID in the account. */
  conversionActionIds: ReadonlyMap<string, string>;
}

export interface MetaDelivery {
  client: MetaClient;
}

export interface MicrosoftDelivery {
  client: MicrosoftAdsClient;
  /** Part of the ledger's hash of where a conversion went (corrections). */
  customerAccountId: string;
}

export interface TikTokDelivery {
  client: TikTokClient;
}

export interface PortalMapping {
  salesSimulatorSourceIds: readonly string[];
  showedStageId: string | null;
}

export interface SalesforceDelivery {
  config: SalesforceConfig;
  /** Absent (there is no live client): an amount the change didn't carry is left out. */
  reader?: SalesforceRecordReader;
}

export interface GoHighLevelDelivery {
  config: GoHighLevelConfig;
  /** Absent (no app credentials): nothing is read back from HighLevel. */
  reader?: GoHighLevelReader;
}

export interface FollowUp {
  queue: string;
  data: DeliveryJobData;
  /** Deterministic, so scheduling the same follow-up twice makes one job. */
  id: string;
  singletonKey: string;
  startAfter: Date;
}

export interface DeliveryDeps {
  prisma: PrismaClient;
  /** Prisma's interactive-transaction limits, for a worker far from the database. */
  transaction?: { timeout: number; maxWait: number };
  /** A HubSpot client acting for one portal (OAuth). */
  clientFor: (portalId: bigint) => HubSpotClient;
  mappingFor: (portalId: bigint) => PortalMapping;
  /** Absent: that destination has no credentials, and its events wait. */
  google?: GoogleDelivery;
  meta?: MetaDelivery;
  /** Absent: not configured, and its events are withheld as that (ADR 0016). */
  microsoft?: MicrosoftDelivery;
  tiktok?: TikTokDelivery;
  /** Absent: Salesforce isn't set up, and its jobs are dead-lettered for replay. */
  salesforce?: SalesforceDelivery;
  /** Absent: GoHighLevel isn't set up, and its jobs are dead-lettered for replay. */
  gohighlevel?: GoHighLevelDelivery;
  /** Send a later job (a status poll, or a send that has to wait). */
  schedule: (followUp: FollowUp) => Promise<void>;
  now?: () => Date;
  log?: (event: Record<string, unknown>) => void;
}
