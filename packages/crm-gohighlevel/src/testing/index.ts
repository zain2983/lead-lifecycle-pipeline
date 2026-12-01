import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import type { GoHighLevelEventType } from "../events.ts";
import type { GoHighLevelReader } from "../reader.ts";
import type {
  GoHighLevelTokenStore,
  StoredGoHighLevelToken,
  TokenRefreshFailure,
} from "../token-store.ts";

/**
 * Fixtures and fakes built from HighLevel's documentation. They imitate the documentation, not a live
 * account. Every key pair is made on the spot: HighLevel's private key is nobody's but theirs.
 */
export const fakeId = () => randomUUID().replaceAll("-", "").slice(0, 20);

export function testKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    /** The `X-GHL-Signature` value for these exact bytes. */
    sign: (rawBody: string) =>
      sign(null, Buffer.from(rawBody, "utf8"), privateKey).toString("base64"),
  };
}

export interface FixtureEvent {
  type: GoHighLevelEventType;
  locationId: string;
  /** The contact's or opportunity's ID. */
  id: string;
  at?: Date;
  webhookId?: string;
  fields?: Record<string, unknown>;
}

/** A webhook body shaped like the documented examples. */
export function webhookBody(event: FixtureEvent): Record<string, unknown> {
  return {
    type: event.type,
    locationId: event.locationId,
    id: event.id,
    ...event.fields,
    timestamp: (event.at ?? new Date()).toISOString(),
    webhookId: event.webhookId ?? randomUUID(),
  };
}

/** Records by ID. An ID set to an `Error` throws it, as a failed read would; an unknown ID answers null. */
export class FakeGoHighLevelReader implements GoHighLevelReader {
  readonly reads: { kind: "contact" | "opportunity"; id: string }[] = [];
  readonly contacts = new Map<string, { email: string | null } | Error>();
  readonly opportunities = new Map<
    string,
    { contactId: string | null; monetaryValue: number | null } | Error
  >();

  async contact(_locationId: string, contactId: string) {
    this.reads.push({ kind: "contact", id: contactId });
    const found = this.contacts.get(contactId);
    if (found instanceof Error) throw found;
    return found ?? null;
  }

  async opportunity(_locationId: string, opportunityId: string) {
    this.reads.push({ kind: "opportunity", id: opportunityId });
    const found = this.opportunities.get(opportunityId);
    if (found instanceof Error) throw found;
    return found ?? null;
  }
}

/** An in-memory token store whose lock is a promise chain per location. */
export function memoryTokenStore() {
  const tokens = new Map<string, StoredGoHighLevelToken>();
  const failures: ({ locationId: string } & TokenRefreshFailure)[] = [];
  const locks = new Map<string, Promise<unknown>>();
  const store: GoHighLevelTokenStore = {
    async save(token) {
      tokens.set(token.locationId, token);
    },
    withLock(locationId, work) {
      const turn = (locks.get(locationId) ?? Promise.resolve()).then(async () => {
        let next: StoredGoHighLevelToken | undefined;
        const stored = tokens.get(locationId) ?? null;
        const result = await work(stored, async (record) => {
          if (!stored) return;
          next = {
            ...stored,
            refreshToken: record.refreshToken,
            accessTokenExpiresAt: record.accessTokenExpiresAt,
            scopes: record.scopes ?? stored.scopes,
          };
        });
        if (next) tokens.set(locationId, next);
        return result;
      });
      locks.set(
        locationId,
        turn.catch(() => {}),
      );
      return turn;
    },
    async recordFailure(locationId, failure) {
      failures.push({ locationId, ...failure });
    },
  };
  return { store, tokens, failures };
}
