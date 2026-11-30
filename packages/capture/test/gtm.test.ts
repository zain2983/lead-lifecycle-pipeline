import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Consistency only: this checks the committed file against the dataLayer contract and itself. It says
// nothing about whether GTM accepts it.
const file = path.resolve(import.meta.dirname, "../../../integrations/gtm/container.json");
const raw = readFileSync(file, "utf8");
const version = JSON.parse(raw).containerVersion as {
  tag: { name: string; firingTriggerId: string[]; consentSettings: { consentStatus: string } }[];
  trigger: { triggerId: string; customEventFilter: { parameter: { value: string }[] }[] }[];
  variable: { name: string; type: string; parameter: { key: string; value: string }[] }[];
};

describe("the GTM container file", () => {
  it("refers only to triggers and variables it defines", () => {
    const triggers = new Set(version.trigger.map((t) => t.triggerId));
    for (const tag of version.tag) {
      for (const id of tag.firingTriggerId) expect(triggers).toContain(id);
    }
    const names = new Set([...version.variable.map((v) => v.name), "_event"]);
    for (const [, name] of raw.matchAll(/\{\{([^}]+)\}\}/g)) expect(names).toContain(name);
  });

  it("listens for the library's events and reads only its keys", () => {
    const events = version.trigger.map((t) => t.customEventFilter[0]?.parameter[1]?.value);
    expect(new Set(events)).toEqual(new Set(["llp.page_view", "llp.lead_accepted"]));
    const keys = version.variable
      .filter((v) => v.type === "v")
      .map((v) => v.parameter.find((p) => p.key === "name")?.value);
    expect(keys).toEqual(["site_key", "page_path", "form_id", "event_id", "meta_pixel_allowed"]);
  });

  it("requires consent on every tag and shares the event ID with the Pixel", () => {
    for (const tag of version.tag) expect(tag.consentSettings.consentStatus).toBe("NEEDED");
    expect(raw).toContain('eventID: \\"{{DLV - event_id}}\\"');
  });
});
