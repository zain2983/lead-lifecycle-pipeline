import { Prisma, type PrismaClient } from "@repo/db";

/**
 * Where a sub-account's OAuth install lives (`gohighlevel_oauth_token`), on the pattern of HubSpot's token
 * store: the refresh token **encrypted**, never the access token. The difference is rotation: HighLevel's
 * refresh token is single-use, so reading it, spending it and storing its successor happen under one lock.
 * Nothing here encrypts or decrypts: the store moves ciphertext only.
 */
export interface EncryptedRefreshToken {
  ciphertext: Uint8Array;
  iv: Uint8Array;
  authTag: Uint8Array;
}

export interface StoredGoHighLevelToken {
  locationId: string;
  companyId: string | null;
  refreshToken: EncryptedRefreshToken;
  scopes: string[];
  accessTokenExpiresAt: Date | null;
}

export interface TokenRefreshRecord {
  at: Date;
  accessTokenExpiresAt: Date;
  refreshToken: EncryptedRefreshToken;
  /** Only when HighLevel sent them. */
  scopes?: string[];
}

/** Never holds a token. */
export interface TokenRefreshFailure {
  at: Date;
  kind: "rejected" | "invalid_response" | "unknown";
  status?: number;
  message: string;
}

export interface GoHighLevelTokenStore {
  /** An install: replaces the location's refresh token and clears its refresh bookkeeping. */
  save(token: StoredGoHighLevelToken): Promise<void>;
  /**
   * Run `work` while holding the location's lock, across processes. `work` gets the token as stored now and
   * may replace it; the replacement is committed when `work` returns, and dropped if it throws.
   */
  withLock<T>(
    locationId: string,
    work: (
      stored: StoredGoHighLevelToken | null,
      replace: (record: TokenRefreshRecord) => Promise<void>,
    ) => Promise<T>,
  ): Promise<T>;
  recordFailure(locationId: string, failure: TokenRefreshFailure): Promise<void>;
}

const bytes = (value: Uint8Array): Uint8Array<ArrayBuffer> => Uint8Array.from(value);

const encrypted = (token: EncryptedRefreshToken) => ({
  refreshTokenCiphertext: bytes(token.ciphertext),
  refreshTokenIv: bytes(token.iv),
  refreshTokenAuthTag: bytes(token.authTag),
});

/** `timeoutMs` must exceed the token request's own timeout: the lock is held across it. */
export function prismaGoHighLevelTokenStore(
  db: PrismaClient,
  options: { timeoutMs?: number } = {},
): GoHighLevelTokenStore {
  return {
    async save(token) {
      const fields = {
        companyId: token.companyId,
        ...encrypted(token.refreshToken),
        scopes: token.scopes,
        accessTokenExpiresAt: token.accessTokenExpiresAt,
        lastRefreshedAt: null,
        lastRefreshError: Prisma.DbNull,
        lastRefreshErrorAt: null,
      };
      await db.goHighLevelOAuthToken.upsert({
        where: { locationId: token.locationId },
        create: { locationId: token.locationId, ...fields },
        update: fields,
      });
    },

    withLock(locationId, work) {
      return db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`gohighlevel-token:${locationId}`}, 0))`;
          const row = await tx.goHighLevelOAuthToken.findUnique({ where: { locationId } });
          const stored = row && {
            locationId,
            companyId: row.companyId,
            refreshToken: {
              ciphertext: row.refreshTokenCiphertext,
              iv: row.refreshTokenIv,
              authTag: row.refreshTokenAuthTag,
            },
            scopes: row.scopes,
            accessTokenExpiresAt: row.accessTokenExpiresAt,
          };
          return work(stored, async (record) => {
            await tx.goHighLevelOAuthToken.update({
              where: { locationId },
              data: {
                ...encrypted(record.refreshToken),
                accessTokenExpiresAt: record.accessTokenExpiresAt,
                lastRefreshedAt: record.at,
                lastRefreshError: Prisma.DbNull,
                lastRefreshErrorAt: null,
                ...(record.scopes ? { scopes: record.scopes } : {}),
              },
            });
          });
        },
        { timeout: options.timeoutMs ?? 30_000, maxWait: 15_000 },
      );
    },

    async recordFailure(locationId, failure) {
      const { at, ...detail } = failure;
      await db.goHighLevelOAuthToken.updateMany({
        where: { locationId },
        data: { lastRefreshError: { ...detail }, lastRefreshErrorAt: at },
      });
    },
  };
}
