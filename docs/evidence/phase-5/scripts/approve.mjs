const id = process.argv[2];
const post = async (label, body) => {
  const r = await fetch(`http://localhost:3100/api/console/approvals/${id}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  console.log(new Date().toISOString(), label, "->", r.status, await r.text());
};
await post("wrong passcode, approve", { decision: "approve", passcode: "not-the-passcode" });
const ok = {
  decision: "approve",
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: run with node, not as a Turborepo task
  passcode: process.env.ADMIN_PASSCODE,
  approver: "evidence script (a person normally clicks this)",
  comment: "Phase 5 end-to-end check",
};
await post("approve", ok);
await post("approve again", ok);
await post("reject afterwards", { ...ok, decision: "reject" });
