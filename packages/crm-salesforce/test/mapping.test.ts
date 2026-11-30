import { describe, expect, it } from "vitest";
import {
  changeOriginClient,
  mapSalesforceChange,
  type SalesforceChange,
  salesforceConfig,
} from "../src/mapping.ts";
import { fakeId, LIGHTNING_ORIGIN } from "../src/testing/index.ts";

const sales = fakeId("005");
const simulator = fakeId("005");
const integration = fakeId("005");
const input = {
  orgId: fakeId("00D"),
  integrationUserIds: integration,
  ownClientNames: "lifecycle-pipeline",
  salesUserIds: sales,
  simulatedSalesUserIds: simulator,
  mqlLeadStatuses: "Qualified",
  showedStageNames: "Meeting Showed",
};
const config = salesforceConfig(input);

const stage = (value: string, over: Partial<SalesforceChange> = {}): SalesforceChange => ({
  entityName: "Opportunity",
  changeType: "UPDATE",
  changedFields: ["StageName", "LastModifiedDate"],
  fields: { StageName: value },
  commitUser: sales,
  changeOrigin: LIGHTNING_ORIGIN,
  ...over,
});
const status = (value: string, over: Partial<SalesforceChange> = {}) =>
  stage(value, {
    entityName: "Lead",
    changedFields: ["Status"],
    fields: { Status: value },
    ...over,
  });
const map = (change: SalesforceChange, vertical: "b2b_saas" | "rehab" = "b2b_saas") =>
  mapSalesforceChange(change, { vertical, config });

describe("mapSalesforceChange (docs/adr/0014)", () => {
  it("maps stages by vertical, as for HubSpot", () => {
    const changes = [
      status("Qualified"),
      status("Closed - Converted"),
      stage("Meeting Showed"),
      stage("Closed Won"),
    ];
    expect(changes.map((c) => map(c))).toMatchObject([
      { action: "mql", tier: "secondary", repeatable: false },
      { action: "sql_accepted", tier: "primary", repeatable: false },
      { action: "showed", tier: "primary", repeatable: true },
      { action: "closed_won", tier: "primary", repeatable: true, recordedBy: "person" },
    ]);
    expect(changes.map((c) => map(c, "rehab"))).toMatchObject(
      ["qualified_call", "verified", "showed", "admit"].map((action) => ({ action })),
    );
  });

  it("counts a field only when this change set it", () => {
    const none = { type: "none", reason: "no_stage_change" };
    expect(map(stage("Closed Won", { changedFields: ["Amount"] }))).toEqual(none);
    expect(map(stage("Closed Won", { changeType: "CREATE", changedFields: [] }))).toMatchObject({
      action: "closed_won",
    });
    for (const changeType of ["DELETE", "UNDELETE", "SNAPSHOT", "GAP_UPDATE", "GAP_OVERFLOW"]) {
      expect(map(stage("Closed Won", { changeType }))).toEqual(none);
    }
    expect(map(stage("Closed Lost"))).toEqual(none);
    expect(map(status("Closed Won"))).toEqual(none);
    expect(map(stage("Closed Won", { entityName: "Account" }))).toEqual(none);
  });

  it("ignores our own writes, by user or by client name", () => {
    const own = { type: "none", reason: "own_change" };
    expect(map(stage("Closed Won", { commitUser: integration }))).toEqual(own);
    const ours = "com/salesforce/api/rest/60.0;client=lifecycle-pipeline";
    expect(map(stage("Closed Won", { changeOrigin: ours }))).toEqual(own);
    expect(map(stage("Closed Won", { commitUser: simulator, changeOrigin: ours }))).toEqual(own);
  });

  it("needs a listed user, and a person's own client", () => {
    const refused = { type: "none", reason: "not_a_sales_user" };
    expect(map(stage("Closed Won", { commitUser: fakeId("005") }))).toEqual(refused);
    expect(map(stage("Closed Won", { commitUser: null }))).toEqual(refused);
    // An API app signed in as the sales user, with or without a client name.
    for (const changeOrigin of [
      "com/salesforce/api/rest/60.0;client=bulk-sync",
      "com/salesforce/api/rest/60.0",
    ]) {
      expect(map(stage("Closed Won", { changeOrigin }))).toEqual(refused);
    }
    expect(map(stage("Closed Won", { changeOrigin: null }))).toMatchObject({
      recordedBy: "person",
    });
    expect(
      map(stage("Closed Won", { commitUser: simulator, changeOrigin: "x;client=sim" })),
    ).toMatchObject({ recordedBy: "simulated_sales", tier: "primary" });
  });

  it("reads the client out of changeOrigin", () => {
    expect(changeOriginClient(LIGHTNING_ORIGIN)).toBe("SfdcInternalAPI");
    expect(changeOriginClient("com/salesforce/api/soap/49.0;client=Astro")).toBe("Astro");
    expect(changeOriginClient("com/salesforce/api/soap/49.0")).toBeNull();
    expect(changeOriginClient(null)).toBeNull();
  });
});

describe("salesforceConfig fails closed", () => {
  it("defaults to the standard converted status and won stage, with no mql or showed", () => {
    const plain = salesforceConfig({ orgId: fakeId("00D"), integrationUserIds: integration });
    expect(plain).toMatchObject({
      sqlLeadStatuses: ["Closed - Converted"],
      wonStageNames: ["Closed Won"],
      mqlLeadStatuses: [],
      showedStageNames: [],
      salesUserIds: [],
    });
  });

  it.each([
    [{ integrationUserIds: "" }, "integration user"],
    [{ salesUserIds: integration }, "two of"],
    [{ simulatedSalesUserIds: sales }, "two of"],
    [{ salesUserIds: sales.slice(0, 15) }, "18 characters"],
    [{ orgId: "00D" }, "org ID"],
    [{ mqlLeadStatuses: "Closed - Converted" }, "both mql and sql"],
    [{ showedStageNames: "Closed Won" }, "both showed and won"],
  ])("refuses %o", (over, message) => {
    expect(() => salesforceConfig({ ...input, ...over })).toThrow(message);
  });
});
