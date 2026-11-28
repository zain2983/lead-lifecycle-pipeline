const id = process.argv[2];
const names = ["triage_disposition", "triage_confidence", "hs_lead_status", "lifecyclestage"];
const r = await fetch(
  `https://api.hubapi.com/crm/v3/objects/contacts/${id}?properties=${names.join(",")}&propertiesWithHistory=${names.join(",")}`,
  { headers: { Authorization: `Bearer ${process.env.HUBSPOT_SERVICE_KEY_DEMO.trim()}` } },
);
const d = await r.json();
console.log(r.status, "read at", new Date().toISOString());
for (const n of names)
  console.log(
    n,
    "=",
    JSON.stringify(d.properties?.[n] ?? null),
    "history:",
    JSON.stringify(
      (d.propertiesWithHistory?.[n] ?? []).map((h) => ({
        value: h.value,
        at: h.timestamp,
        sourceType: h.sourceType,
        sourceId: h.sourceId,
      })),
    ),
  );
