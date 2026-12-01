import { describe, expect, it } from "vitest";
import { type GoHighLevelChange, gohighlevelConfig, mapGoHighLevelChange } from "../src/index.ts";

const config = gohighlevelConfig({
  locationIds: "loc",
  salesPipelineIds: "sales",
  simulatedSalesPipelineIds: "sim",
  mqlStageIds: "s-mql",
  sqlStageIds: "s-sql",
  showedStageIds: "s-showed",
});

const change = (over: Partial<GoHighLevelChange> = {}): GoHighLevelChange => ({
  eventType: "OpportunityStageUpdate",
  pipelineId: "sales",
  pipelineStageId: "s-sql",
  status: "open",
  ...over,
});
const map = (
  over: Partial<GoHighLevelChange> = {},
  context: { vertical?: "b2b_saas" | "rehab"; ownWrite?: boolean } = {},
) =>
  mapGoHighLevelChange(change(over), {
    vertical: context.vertical ?? "b2b_saas",
    config,
    ownWrite: context.ownWrite ?? false,
  });
const none = (reason: string) => ({ type: "none", reason });

describe("ghl-stage-1", () => {
  it("maps each listed stage to the shared action and tier", () => {
    expect(map({ pipelineStageId: "s-mql" })).toMatchObject({ action: "mql", tier: "secondary" });
    expect(map()).toMatchObject({ action: "sql_accepted", tier: "primary", recordedBy: "person" });
    expect(map({ pipelineStageId: "s-showed" })).toMatchObject({ action: "showed" });
    expect(map({}, { vertical: "rehab" })).toMatchObject({ action: "verified" });
  });

  it("takes status won on a status update or a creation", () => {
    for (const eventType of ["OpportunityStatusUpdate", "OpportunityCreate"]) {
      expect(map({ eventType, status: "won" })).toMatchObject({
        action: "closed_won",
        repeatable: true,
      });
    }
  });

  it("judges only the field the event says changed", () => {
    // A won opportunity moving to another stage isn't a second win…
    expect(map({ status: "won", pipelineStageId: "s-other" })).toEqual(none("no_stage_change"));
    // …and a status change doesn't recount the stage it happens to be in.
    expect(map({ eventType: "OpportunityStatusUpdate", status: "lost" })).toEqual(
      none("no_stage_change"),
    );
    expect(map({ eventType: "ContactUpdate" })).toEqual(none("no_stage_change"));
  });

  it("ignores our own write, whoever's pipeline it is", () => {
    expect(map({}, { ownWrite: true })).toEqual(none("own_change"));
  });

  it("converts nothing outside the declared pipelines", () => {
    expect(map({ pipelineId: "automation" })).toEqual(none("not_a_sales_pipeline"));
    expect(map({ pipelineId: "sim" })).toMatchObject({ recordedBy: "simulated_sales" });
    const bare = gohighlevelConfig({ locationIds: "loc", sqlStageIds: "s-sql" });
    expect(
      mapGoHighLevelChange(change(), { vertical: "b2b_saas", config: bare, ownWrite: false }),
    ).toEqual(none("not_a_sales_pipeline"));
  });

  it("says when the changed field wasn't sent", () => {
    expect(map({ pipelineStageId: null })).toEqual(none("field_missing"));
    expect(map({ eventType: "OpportunityStatusUpdate", status: null })).toEqual(
      none("field_missing"),
    );
    expect(map({ pipelineId: null })).toEqual(none("field_missing"));
  });

  it("refuses ambiguous settings", () => {
    expect(() => gohighlevelConfig({ locationIds: "" })).toThrow(/location/);
    expect(() =>
      gohighlevelConfig({
        locationIds: "l",
        salesPipelineIds: "p",
        simulatedSalesPipelineIds: "p",
      }),
    ).toThrow(/pipeline/);
    expect(() =>
      gohighlevelConfig({ locationIds: "l", sqlStageIds: "s", wonStageIds: "s" }),
    ).toThrow(/two things/);
    expect(() => gohighlevelConfig({ locationIds: "l", sqlStageIds: "a b" })).toThrow(/IDs/);
  });
});
