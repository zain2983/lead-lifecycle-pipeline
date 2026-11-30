import { createHash } from "node:crypto";
import type { GoogleDestinationConfig } from "@repo/dest-google-datamanager";

/**
 * Which account and conversion action a request went to, as a hash. The ledger masks the IDs, and a
 * restatement must go to the same action or Google records a new conversion (Phase 12).
 */
export function destinationRef(destination: GoogleDestinationConfig): string {
  const { operatingAccountId, conversionActionId } = destination;
  return createHash("sha256")
    .update(`${operatingAccountId}/${conversionActionId}`, "utf8")
    .digest("hex");
}
