import type { SalesforceEntity } from "./events.ts";

/**
 * Read a record as it is now (the REST sObject resource, in a live client). Needed after a gap event, which
 * names records and carries no values, and for an opportunity's amount when the change didn't include it.
 * No live implementation: `./testing` has the fake.
 */
export interface SalesforceRecordReader {
  /**
   * The record's fields by their API names, or null when it doesn't exist. Throws when the answer is
   * unknown (a timeout, an error), so that the caller tries again.
   */
  read(entity: SalesforceEntity, recordId: string): Promise<unknown>;
}
