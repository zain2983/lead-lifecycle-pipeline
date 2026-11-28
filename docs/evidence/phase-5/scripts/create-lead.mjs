const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
const properties = {
  email: `phase5.e2e.${stamp}@indusledger.example.com`,
  firstname: "Phase",
  lastname: "Fivelead",
  phone: "+1 201-555-0150",
  company: "Indus Ledger Works",
  jobtitle: "Controller",
  city: "Karachi",
  country: "Pakistan",
  message:
    "We would like a demo this week and a quote for 40 seats. Budget is approved at over 10k and we plan to start this month.",
};
const r = await fetch("https://api.hubapi.com/crm/v3/objects/contacts", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${process.env.HUBSPOT_SERVICE_KEY_DEMO.trim()}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({ properties }),
});
const d = await r.json();
console.log(
  JSON.stringify({
    at: new Date().toISOString(),
    status: r.status,
    id: d.id,
    createdAt: d.createdAt,
    error: r.ok ? undefined : d.message,
  }),
);
