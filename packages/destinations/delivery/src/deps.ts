import type { HubSpotClient } from "@repo/crm-hubspot";
import type { PrismaClient } from "@repo/db";
import type { DataManagerClient } from "@repo/dest-google-datamanager";
import type { MetaClient } from "@repo/dest-meta-capi";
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

export interface PortalMapping {
  salesSimulatorSourceIds: readonly string[];
  showedStageId: string | null;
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
  /** Send a later job (a status poll, or a send that has to wait). */
  schedule: (followUp: FollowUp) => Promise<void>;
  now?: () => Date;
  log?: (event: Record<string, unknown>) => void;
}
