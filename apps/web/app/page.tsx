export default function Home() {
  return (
    <main>
      <h1>Lead lifecycle pipeline</h1>
      <p>
        A synthetic ad click becomes a lead. An AI triage workflow proposes a disposition and a
        person approves it before anything is written to the CRM. Sales outcomes recorded in the CRM
        go back to the ad platforms as conversions, and a daily reconciliation accounts for every
        record at every hop.
      </p>
      <p>
        Everything here is synthetic. Platform responses are shown exactly as they came back,
        including errors and test-mode results.
      </p>
      <ul>
        <li>
          Demo sites: <a href="/sites/saas">a B2B software site</a> and{" "}
          <a href="/sites/rehab">a sensitive one</a>
        </li>
        <li>
          Health: <code>/api/health</code>
        </li>
        <li>
          Proposals waiting for a person (admin passcode): <code>/console/approvals</code>
        </li>
        <li>
          Case study, the triage agent: <a href="/case-studies/agent">/case-studies/agent</a>
        </li>
        <li>
          Case study, the conversions:{" "}
          <a href="/case-studies/conversions">/case-studies/conversions</a>
        </li>
      </ul>
    </main>
  );
}
