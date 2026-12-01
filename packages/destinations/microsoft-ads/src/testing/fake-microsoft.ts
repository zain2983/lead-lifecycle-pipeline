import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * An in-process stand-in for the two offline conversion operations and the token endpoint, for tests only.
 * **Nothing it returns is a Microsoft response.** The shapes follow the documented ones (`PartialErrors`,
 * `AdApiFaultDetail`) and so do the codes; which requests Microsoft refuses, its HTTP statuses and its texts
 * are the fake's own. Every response carries `x-fake-microsoft: 1` and a tracking ID starting `FAKE-`.
 */
export interface FakeMicrosoftRow {
  MicrosoftClickId?: string;
  ConversionName?: string;
  ConversionTime?: string;
  [key: string]: unknown;
}

export type FakeMicrosoftAnswer = { status: number; body: unknown } | "hang";

export async function startFakeMicrosoft(options: {
  customerId: string;
  customerAccountId: string;
  developerToken: string;
  refreshToken?: string;
  /** Goal names the account has. Unset: any name. */
  goals?: readonly string[];
}) {
  const refreshToken = options.refreshToken ?? "fake-microsoft-refresh";
  const requests: { path: string; rows: FakeMicrosoftRow[] }[] = [];
  /** First copy per click ID, goal name and time: the documented duplicate key. */
  const stored = new Map<string, FakeMicrosoftRow>();
  const adjustments: FakeMicrosoftRow[] = [];
  const faults: FakeMicrosoftAnswer[] = [];
  const hanging: ServerResponse[] = [];
  let tracking = 0;
  let tokens = 0;

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    const path = req.url ?? "";
    const reply = ({ status, body }: { status: number; body: unknown }) => {
      res.writeHead(status, { "content-type": "application/json", "x-fake-microsoft": "1" });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    if (path === "/token") {
      return new URLSearchParams(text).get("refresh_token") === refreshToken
        ? reply({
            status: 200,
            body: { access_token: `fake-access-${++tokens}`, expires_in: 3600 },
          })
        : reply({ status: 400, body: { error: "invalid_grant" } });
    }
    let body: Record<string, FakeMicrosoftRow[] | undefined> = {};
    try {
      body = JSON.parse(text);
    } catch {
      // Answered below as an empty request.
    }
    const apply = path === "/CampaignManagement/v13/OfflineConversions/Apply";
    const rows =
      (apply ? body.OfflineConversions : body.OfflineConversionAdjustments) ??
      ([] as FakeMicrosoftRow[]);
    requests.push({ path, rows });

    const fault = faults.shift();
    if (fault === "hang") return void hanging.push(res);
    if (fault) return reply(fault);
    const operationFault = (status: number, Code: number, ErrorCode: string) =>
      reply({
        status,
        body: {
          TrackingId: `FAKE-${++tracking}`,
          Type: "AdApiFaultDetail",
          Errors: [{ Code, ErrorCode, Message: `${ErrorCode} (fake)` }],
        },
      });
    const { headers } = req;
    if (
      !String(headers.authorization).startsWith("Bearer fake-access-") ||
      headers.developertoken !== options.developerToken
    ) {
      return operationFault(401, 105, "InvalidCredentials");
    }
    if (
      headers.customerid !== options.customerId ||
      headers.customeraccountid !== options.customerAccountId
    ) {
      return operationFault(500, 106, "UserIsNotAuthorized");
    }
    const PartialErrors = rows.flatMap((row, Index) => {
      const error = (Code: number, ErrorCode: string) => [
        { Code, ErrorCode, Index, Message: `${ErrorCode} (fake)` },
      ];
      if (!row.MicrosoftClickId) return error(5603, "OfflineConversionMicrosoftClickIdNullOrEmpty");
      if (options.goals && !options.goals.includes(row.ConversionName ?? "")) {
        return error(5606, "OfflineConversionNameInvalid");
      }
      const key = `${row.MicrosoftClickId}|${row.ConversionName}|${row.ConversionTime}`;
      if (!apply) adjustments.push(row);
      else if (!stored.has(key)) stored.set(key, row);
      return [];
    });
    reply({ status: 200, body: { PartialErrors } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;

  return {
    url,
    tokenUrl: `${url}/token`,
    refreshToken,
    requests,
    stored,
    adjustments,
    /** Answer the next operation with `answer` instead of the fake's own logic. */
    failNext(answer: FakeMicrosoftAnswer) {
      faults.push(answer);
    },
    async close() {
      for (const res of hanging) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
