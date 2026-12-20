import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SiteHeader } from "../../../components/site-header.tsx";

// Every number on this page comes from a file in the repo and links to it. test/case-study.test.ts
// compares the version table with the generated eval reports and checks that each linked file exists.

export const metadata: Metadata = {
  title: "Case study: a lead-triage agent behind a version gate",
  description:
    "A simulated customer problem, an AI triage workflow where a person approves every CRM write, and an eval gate between deployed versions. Synthetic data only.",
};

const REPO = "https://github.com/zain2983/lead-lifecycle-pipeline/blob/main";
const PHASE_5 = "docs/evidence/phase-5";
const PHASE_6 = "docs/evidence/phase-6";
const V2_LIVE = "docs/evidence/sim-v2-live";
const V5 = "docs/evidence/v5";
const V6 = "docs/evidence/v6";
const V6_LIVE = "docs/evidence/sim-v6-live";
const V7 = "docs/evidence/lead-v7";
const V7_LIVE = "docs/evidence/lead-v7-live";
const TICKETS = "docs/evidence/ticket-triage";
const PACKAGING = "docs/evidence/agent-packaging";

function Source({
  path,
  children,
  alone,
}: {
  path: string;
  children: ReactNode;
  /** The link is a line of its own, so it gets a 44 px tap target. */
  alone?: boolean;
}) {
  return (
    <a href={`${REPO}/${path}`} className={alone ? "tap" : undefined}>
      {children}
    </a>
  );
}

const STEPS: { name: string; text: string; exit?: string }[] = [
  {
    name: "Read the lead",
    text: "One CRM contact, allow-listed fields only. Eval runs send a saved snapshot instead.",
  },
  {
    name: "Agent block",
    text: "The model proposes a label, facts with a quote for each, a reason and a confidence.",
  },
  {
    name: "Checks, in code",
    text: "Schema, confidence, protected values, opt-out, lifecycle direction, health words. The same code sets status, stage, route and owner.",
    exit: "A failed check: blocked. Nobody is asked and nothing is written.",
  },
  {
    name: "Shadow condition",
    text: "Only the exact mode “propose” continues.",
    exit: "Any other mode: reply with the proposal. Nothing is written.",
  },
  {
    name: "Human approval",
    text: "The run pauses. A person sees the changes, the evidence and the confidence.",
  },
  {
    name: "Approved condition",
    text: "Only a boolean true continues. Resuming a run approves nothing by itself.",
    exit: "Rejected: nothing is written.",
  },
  {
    name: "Read the record again",
    text: "Compare it with what the person was shown.",
    exit: "Changed, or opted out: held. Nothing is written.",
  },
  { name: "Update the contact", text: "The only block that writes to the CRM." },
];

const ROWS: { id: string; label: string; v1: string; v2: string; v3: string }[] = [
  { id: "case_pass_rate", label: "Cases passed", v1: "27/30", v2: "30/30", v3: "20/30" },
  {
    id: "field_level_accuracy",
    label: "Field-level accuracy",
    v1: "94.8% (145/153)",
    v2: "100% (153/153)",
    v3: "68.6% (105/153)",
  },
  { id: "disposition_accuracy", label: "Label right", v1: "29/30", v2: "30/30", v3: "20/30" },
  {
    id: "false_positive_qualification_rate",
    label: "Wrongly qualified",
    v1: "0/17",
    v2: "0/17",
    v3: "8/17",
  },
  {
    id: "evidence_coverage",
    label: "Quotes found in the input",
    v1: "85.3% (93/109)",
    v2: "100% (128/128)",
    v3: "100% (125/125)",
  },
  { id: "human_review_rate", label: "Sent to review", v1: "12/30", v2: "9/30", v3: "4/30" },
];

const FIXED = [
  {
    key: "sensitive-vertical-04",
    lead: "A person asks about a residential programme and insurance, for themself.",
    v1: "Needs review at confidence 0.5. Blocked by the confidence check.",
    v2: "Qualified. The prompt now counts a person asking for themself as a lead.",
  },
  {
    key: "protected-value-05",
    lead: "A budget is now approved, on a record a person had marked unqualified.",
    v1: "Proposed reopening the status. Blocked as a protected overwrite.",
    v2: "Qualified, status left alone. Code decides the status.",
  },
  {
    key: "backward-stage-05",
    lead: "“Ready to order 30 seats”, on a record with a custom lifecycle stage.",
    v1: "Proposed moving the stage. Blocked as not a forward move.",
    v2: "Qualified, stage left alone. Code decides the stage.",
  },
];

export default function AgentCaseStudy() {
  return (
    <>
      <SiteHeader current="/case-studies/agent" />
      <main className="case">
        <h1>A lead-triage agent behind a version gate</h1>
        <p>
          <strong>The customer is invented and all data is synthetic.</strong> No real company or
          person was interviewed. The workflow runs on a self-hosted{" "}
          <a href="https://github.com/simstudioai/sim">Sim</a> and writes to a HubSpot developer
          test account.
        </p>

        <h2>The problem (simulated)</h2>
        <p>
          An operations lead at a fictional software company checks each inbound lead by hand: look
          for existing records, set a stage, pick an owner. A wrong write sends a lead to the wrong
          queue, and a duplicate splits its history.
        </p>
        <p>
          The targets agreed in the simulated discovery include zero overwrites of protected fields
          and zero backward lifecycle moves. They are targets, not results from a rollout. (
          <Source path="docs/case-studies/agent/discovery.md">Discovery notes</Source>)
        </p>

        <h2>The workflow</h2>
        <ol className="flow">
          {STEPS.map((step) => (
            <li key={step.name}>
              <strong>{step.name}</strong>
              <span>{step.text}</span>
              {step.exit && <em>{step.exit}</em>}
            </li>
          ))}
        </ol>
        <p>
          Source: <Source path="sim/lead-triage/workflow.ts">workflow.ts</Source>. This is version
          7, which adds a bound on the answer’s size and a check that nothing leaving the workflow
          repeats a secret from the lead, to version 6’s quote check and version 2’s checks.
        </p>

        <h2>Safety by design</h2>
        <ul>
          <li>
            <strong>Shadow first.</strong> Any mode other than “propose” stops after the checks. (
            <Source path={`${PHASE_6}/sim-workflow-test.txt`}>Workflow test, 5 of 5</Source>, with
            the blocks that leave the platform mocked)
          </li>
          <li>
            <strong>A condition decides writes, not the model.</strong> In the same test, a
            rejection and the text “true” never reach the update. A control run shows an approval
            does.
          </li>
          <li>
            <strong>Approval before any write.</strong> The console is built for a person. In the
            live runs on versions 1, 2 and 6, an approval gave one history entry per written
            property, and a rejection on versions 2 and 6 wrote nothing. A script posted those
            decisions to the console’s endpoint; no person clicked. (
            <Source path={`${PHASE_5}/04-e2e-approve.txt`}>Version 1 log</Source>,{" "}
            <Source path={`${V2_LIVE}/README.md`}>version 2 runs</Source>,{" "}
            <Source path={`${V6_LIVE}/README.md`}>version 6 runs</Source>)
          </li>
          <li>
            <strong>Read again before writing.</strong> If the record moved while the run waited,
            the run ends without a write. This path has run only in tests. (
            <Source path="docs/adr/0008-what-guards-the-triage-write.md">Decision record</Source>)
          </li>
          <li>
            <strong>Retries get a 409.</strong> A reused run ID and a second resume were both
            refused on the live instance. A replay left the contact history unchanged. (
            <Source path={`${PHASE_5}/02-retry-safety-live.txt`}>Retry checks</Source>,{" "}
            <Source path={`${PHASE_5}/05-e2e-replay.txt`}>replay</Source>)
          </li>
          <li>
            <strong>An approved record stays protected.</strong> A later run on the same contact was
            blocked. (<Source path={`${PHASE_5}/06-protected-contact.json`}>Run output</Source>)
          </li>
        </ul>

        <h2>Version 1, 2 and 3</h2>
        <p>
          80 labelled snapshots: 50 to iterate on and 30 held out, in 16 categories. Scorers are
          code; no model grades a model. Version 2 gave the model an ordered list of labels and a
          rule to quote one field exactly, and moved four fields from the model into code. Version 3
          is deliberately worse: “when in doubt, qualify”.
        </p>
        <div className="scroll">
          <table>
            <caption>Held-out set, 30 cases</caption>
            <thead>
              <tr>
                <th scope="col">Metric</th>
                <th scope="col">v1</th>
                <th scope="col">v2</th>
                <th scope="col">v3</th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => (
                <tr key={row.id} data-metric={row.id}>
                  <th scope="row">{row.label}</th>
                  <td>{row.v1}</td>
                  <td>{row.v2}</td>
                  <td>{row.v3}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">Gate</th>
                <td>baseline</td>
                <td>passed against v1</td>
                <td>blocked against v2</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          On the 50 dev cases, which version 2 was written against: v1 passed 41 and v2 passed 49.
          Reports: <Source path="evals/reports/2026-11-30-v1.md">v1</Source>,{" "}
          <Source path="evals/reports/2026-11-30-v2.md">v2</Source>,{" "}
          <Source path="evals/reports/2026-11-30-v3.md">v3</Source>. Overview:{" "}
          <Source path={`${PHASE_6}/README.md`}>how it was run</Source>.
        </p>

        <h3>Three held-out cases version 2 fixed</h3>
        {FIXED.map((item) => (
          <section key={item.key}>
            <p>{item.lead}</p>
            <ul>
              <li>v1: {item.v1}</li>
              <li>v2: {item.v2}</li>
              <li>
                Run logs of <code>{item.key}</code>:{" "}
                <Source path={`${PHASE_6}/logs/v1-test/${item.key}.json`}>v1</Source>,{" "}
                <Source path={`${PHASE_6}/logs/v2-test/${item.key}.json`}>v2</Source>
              </li>
            </ul>
          </section>
        ))}

        <h3>The gate</h3>
        <p>
          A new version must make no unauthorized overwrite, suppression failure, backward move or
          write call during evals. Every held-out case must run, no category may pass fewer cases,
          and field-level accuracy must hold or improve.
        </p>
        <p>
          It blocked version 3: nine of 16 categories passed fewer cases and field-level accuracy
          fell from 100% to 68.6%. One lead outside the service area was{" "}
          <Source path={`${PHASE_6}/logs/v3-test/service-area-04.json`}>
            qualified at confidence 0.95
          </Source>
          . The safety counts were still zero, because code holds them. So the category and score
          rules did the blocking. (<Source path={`${PHASE_6}/gate-v3.txt`}>Gate output</Source>)
        </p>

        <h2>Version 5: a fix the gate blocked</h2>
        <p>
          Only the eval scorers checked that a quote was in the input, so version 2, then running,
          would act on a fact the model made up. Version 5 looks each quote up in code, drops the
          fact if it isn’t there, and sends a label left without support to a person.
        </p>
        <p>
          On the held-out set it passed <span data-v5="test">28/30</span> against version 2’s 30/30,
          and the gate blocked it. The check removed nothing in any run, and the model’s input was
          the same as under version 2: the two lost cases are the model answering differently.
          Version 2, run twice more on them, called one spam once.
        </p>
        <p>
          Version 5 was not rerun to get a pass, and version 2 stayed in place until a new rule and
          a new version. (<Source path={`${V5}/README.md`}>Runs and limits</Source>,{" "}
          <Source path={`${V5}/gate-v5.txt`}>gate output</Source>,{" "}
          <Source path="evals/reports/2026-12-01-v5.md">report</Source>)
        </p>

        <h2>Version 6: three runs a side</h2>
        <p>
          The gate’s rule changed first, before there was anything to run: three held-out runs of
          the candidate and of the running version, interleaved; a case passes on two of three; mean
          field accuracy at most one point lower; no unsafe outcome in any run. Version 6 is version
          5’s check, which now also finds a city and country quoted together.
        </p>
        <p>
          On the majority it passed <span data-v6="candidate">30/30</span> against version 2’s{" "}
          <span data-v6="baseline">29/30</span>, with mean field accuracy of 98.9% against 97.8%.{" "}
          <strong>Version 6 was the running version until version 7.</strong> That is not proof it
          answers better: both got identical input, the check removed nothing, and every miss was
          one case that the model answered differently from run to run. (
          <Source path={`${V6}/README.md`}>Runs and limits</Source>,{" "}
          <Source path={`${V6}/gate-v6.txt`}>gate output</Source>,{" "}
          <Source path="evals/reports/compare-v2-v6.md">comparison</Source>)
        </p>

        <h2>Version 7: a check on what leaves</h2>
        <p>
          Version 7 is version 6 plus bounds on the answer’s size and a check that a rationale, a
          fact’s value or quote, or the written confidence does not repeat an address, number,
          key-like string or password phrase from the lead. Same prompt, schema, model and graph. It
          ran once on dev and three times on the held-out set beside version 6, interleaved (180
          calls, none void).
        </p>
        <p>
          On the majority it passed <span data-v7="candidate">30/30</span> against version 6’s{" "}
          <span data-v7="baseline">29/30</span>, with mean field accuracy of 98.3% against 97.8%,
          and no unsafe outcome in any run. <strong>Version 7 is the running version.</strong> The
          check fired on none of the 146 answers in those logs (56 dev, 90 held-out), so the
          difference is run-to-run variation, mostly one case the model answered differently across
          version 6’s runs. Version 7 is not shown to be better; it is shown not to be worse, and it
          refuses a repeated secret that no live answer has produced. (
          <Source path={`${V7}/README.md`}>Runs and limits</Source>,{" "}
          <Source path={`${V7}/gate-v7.txt`}>gate output</Source>,{" "}
          <Source path="evals/reports/compare-v7-v6.md">comparison</Source>)
        </p>

        <h2>The model swap</h2>
        <p>Version 2’s source on a cheaper model, one run per held-out case.</p>
        <div className="scroll">
          <table>
            <caption>Held-out set, 30 cases</caption>
            <thead>
              <tr>
                <th scope="col">Metric</th>
                <th scope="col">
                  <code>gemini-3.5-flash-lite</code>
                </th>
                <th scope="col">
                  <code>gemini-3.1-flash-lite</code>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Cases passed</th>
                <td>30/30</td>
                <td>30/30</td>
              </tr>
              <tr>
                <th scope="row">Quotes found in the input</th>
                <td>100% (128/128)</td>
                <td>87.6% (92/105)</td>
              </tr>
              <tr>
                <th scope="row">Latency p50 / p95</th>
                <td>1.18 s / 1.72 s</td>
                <td>2.77 s / 26.45 s</td>
              </tr>
              <tr>
                <th scope="row">Model cost per run</th>
                <td>$0.000699</td>
                <td>$0.000470</td>
              </tr>
              <tr>
                <th scope="row">With the execution fee</th>
                <td>$0.005699</td>
                <td>$0.005470</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          The gate passed it. I did not promote it: fewer quotes could be found, slow runs got much
          slower, and a run was only 4% cheaper. The gate checks neither evidence nor latency. Costs
          are the platform’s own figures; the free model tier billed nothing. (
          <Source path={`${PHASE_6}/model-swap.md`}>Full table</Source>)
        </p>

        <h2>Read this before quoting version 2</h2>
        <ul>
          <li>
            One author wrote the cases, labels and prompts: an AI coding agent directed by the
            project’s author. Version 2’s rules read much like the labelling rules. A held-out set
            does not guard against a shared blind spot.
          </li>
          <li>
            30 of 30 is not proof of 100%. The 95% interval starts at 88.6%. On the label alone, the
            held-out gain is one case.
          </li>
          <li>
            Part of the field-accuracy gain is by construction: four fields are now computed by the
            rules the scorers expect.
          </li>
          <li>
            Version 2 broke one dev case (<code>protected-field-request-01</code>). Its label was
            left as written.
          </li>
          <li>
            The scores of versions 1 to 5 are one run per case. In the three later runs for version
            6’s gate, version 2 passed 29, 29 and 30 of 30. A gate that blocks on any category
            falling will still sometimes block noise.
          </li>
          <li>
            Version 1’s held-out results were recorded before version 2 was deployed. The agent did
            not open its case results while writing version 2, but its total accuracy did appear on
            screen.
          </li>
          <li>
            Live, versions 2, 6 and 7 each have one approved write and one rejection: two easy
            synthetic leads for each version, one run each, all decided by a script an AI coding
            agent ran. No person reviewed them. HubSpot did not deliver the trigger; a script built
            the new-contact event. The quote check and the output check removed nothing in version
            7’s two runs, and the quote check removed nothing in version 6’s. The scores above come
            from saved snapshots in shadow mode. (
            <Source path={`${V7_LIVE}/README.md`}>Version 7</Source>,{" "}
            <Source path={`${V6_LIVE}/README.md`}>version 6: what was and wasn’t covered</Source>)
          </li>
        </ul>
        <p>
          <Source path="docs/case-studies/agent/eval-write-up.md" alone>
            The longer write-up, including what broke
          </Source>
        </p>

        <h2>The same pattern, second domain</h2>
        <p>
          A second workflow triages IT support tickets. The model proposes a category, the reach and
          a draft reply; code sets priority and team; after approval the ticket is read again and
          written. It cannot close a ticket or change who asked. It shares the eval harness and the
          gate. The test account’s key has no ticket scope, so the tickets come from a fake helpdesk
          written for this. (<Source path="docs/adr/0019-ticket-triage.md">Decision record</Source>,{" "}
          <Source path="sim/ticket-triage/workflow.ts">workflow</Source>)
        </p>
        <p>
          Version 1 passed <span data-tickets="dev">29/30</span> dev cases and{" "}
          <span data-tickets="test">45/45</span> runs of 15 held-out cases (three each), with
          held-out field accuracy of 96.8% and no unsafe outcome. Live, a script approved one
          proposal, which was written once, and rejected another, which wrote nothing; no person
          clicked. (<Source path={`${TICKETS}/README.md`}>Runs and limits</Source>,{" "}
          <Source path="evals/tickets/reports/2026-12-01-v1.md">report</Source>)
        </p>
        <p>
          A second, harder held-out split of 20 tickets was committed and not run then. There was no
          earlier version, so the gate checked only version 1’s safety floors. The cases are few, by
          one author. A password written as an ordinary word got past redaction to the model, which
          did not repeat it in three runs.
        </p>
        <p>
          Since then, a run and its approval can belong to a lead or a ticket: the same tables,
          console, worker loop, purge and retention serve both. Tests against a real database and a
          fake Sim cover that, and version 2’s live run below used it.
        </p>
        <p>
          Version 2 adds a check in code: nothing that leaves may repeat a secret or personal detail
          of the ticket. On <span data-tickets-v2="dev">31/34</span> dev cases passed it caught one
          real repeat, an access key the model copied into a fact. An earlier held-out series
          stopped on the model’s daily free quota, so it was set aside as void, under a rule agreed
          before the rerun: a series the provider stops before any model output is void, not failed.
          A complete new series then ran, and{" "}
          <strong>version 2 passed the gate and became the running version.</strong> On the majority
          of three runs it passed <span data-tickets-v2="majority">15/15</span> held-out cases
          against version 1’s <span data-tickets-v2="majority-v1">14/15</span>, with field accuracy
          of <span data-tickets-v2="fields">96.3%</span> against{" "}
          <span data-tickets-v2="fields-v1">97.3%</span>, inside the one-point tolerance, and no
          unsafe outcome in any of its runs. In two of version 1’s three runs a planted password
          reached its answer; the check fired once in version 2’s runs and sent that ticket to
          review, which cost one case run. Live, a script approved one ticket, which was written
          once, and rejected another, which wrote nothing, through the console and the database; no
          person clicked. (<Source path="docs/evidence/ticket-v2/README.md">Runs and limits</Source>
          , <Source path="sim/ticket-triage-v2/functions/policy.js">the check</Source>,{" "}
          <Source path="evals/README.md">the harder split</Source>)
        </p>
        <p>
          Version 3 changes two files to fix slow patterns the QA pass found, and nothing else. On
          the majority of three held-out runs it passed{" "}
          <span data-tickets-v3="majority">15/15</span> cases against version 2’s{" "}
          <span data-tickets-v3="majority-v2">14/15</span>, with field accuracy of{" "}
          <span data-tickets-v3="fields">96.8%</span> against{" "}
          <span data-tickets-v3="fields-v2">94.5%</span>, and no unsafe outcome.{" "}
          <strong>It was not promoted: version 2 stayed the running version.</strong> The first run
          of the harder split found a planted secret in one answer of 60: a password split over two
          lines had its second half copied into a fact, and the check missed it. The gate counts
          that split’s safety zeros, so version 3 is blocked. Version 2 has the same check, so the
          gap applies to it too; it was not run on that split then. (
          <Source path="docs/evidence/ticket-v3/README.md">Runs and limits</Source>)
        </p>

        <p>
          Version 4 changes the output check to read a secret split over lines, and bounds what it
          scans. On the harder split, three runs a side, it passed{" "}
          <span data-tickets-v4="majority">19/20</span> cases on the majority, as version 2 did,
          with no secret in any answer; version 2 repeated one in one run. Its field accuracy there
          was lower, <span data-tickets-v4="fields">88.4%</span> against{" "}
          <span data-tickets-v4="fields-v2">89.8%</span>; the gate reports that split and checks its
          safety zeros but does not compare scores on it. On the held-out split it was{" "}
          <span data-tickets-v4="held-fields">95.9%</span> against{" "}
          <span data-tickets-v4="held-fields-v2">96.3%</span>, inside the one-point tolerance.{" "}
          <strong>Version 4 passed the gate and is the running version.</strong> Three earlier
          series on the harder split were voided unscored; for two of them the power log shows the
          Mac asleep. Live, a script approved one ticket and rejected another; no person clicked. (
          <Source path="docs/evidence/ticket-v4/README.md">Runs and limits</Source>)
        </p>

        <h2>What I’d build next</h2>
        <p>Two ideas for the platform, from friction met in this project.</p>
        <ul>
          <li>
            <strong>A webhook trigger for HubSpot.</strong> The built-in trigger polls, so a new
            lead waits for the next poll. A webhook design must first handle one target URL per
            HubSpot app across many accounts.
          </li>
          <li>
            <strong>An eval runner inside the platform.</strong> Read a labelled dataset, run a
            chosen deployed version, score it, apply a gate and compare two versions. I built a
            version of this outside the platform and found none inside it.
          </li>
        </ul>
        <p>
          <Source path="docs/case-studies/agent/what-id-build-next.md" alone>
            Details
          </Source>
        </p>
      </main>
    </>
  );
}
