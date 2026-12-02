// A decision through the app's passcode route, as the console's buttons send it. **No person clicks here**,
// and the stored approver says so. Run from the repo root with ADMIN_PASSCODE in the environment:
//   node docs/evidence/lead-v7-live/scripts/decide.mjs <approvalId> <approve|reject>
const [id, decision] = process.argv.slice(2);
if (!id || !["approve", "reject"].includes(decision))
  throw new Error("usage: <id> <approve|reject>");
const post = async (label, body) => {
  const r = await fetch(`http://localhost:3100/api/console/approvals/${id}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  console.log(new Date().toISOString(), label, "->", r.status, await r.text());
};
const body = {
  decision,
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: run with node, not as a Turborepo task
  passcode: process.env.ADMIN_PASSCODE,
  approver: "script run by an AI coding agent (no person clicked)",
  comment: "v7 live check",
};
await post(`wrong passcode, ${decision}`, { ...body, passcode: "not-the-passcode" });
await post(decision, body);
await post(`${decision} again`, body);
const other = decision === "approve" ? "reject" : "approve";
await post(`${other} afterwards`, { ...body, decision: other });
