import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SiteFooter } from "../components/site-footer.tsx";
import { SiteHeader } from "../components/site-header.tsx";
import { DestinationsNote } from "../lib/destinations-note.tsx";

// Server-rendered, with no database. Every number here comes from a file in the repo that it links to;
// test/overview.test.ts compares them and checks that each linked file exists.

export const metadata: Metadata = {
  title: "Lead lifecycle pipeline",
  description:
    "Ad click to lead to agent triage to sales outcome to ad-platform conversion, with a record at every hop. Synthetic data only.",
};

const REPO = "https://github.com/zain2983/lead-lifecycle-pipeline";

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
    <a href={`${REPO}/blob/main/${path}`} className={alone ? "tap" : undefined}>
      {children}
    </a>
  );
}

const STEPS = [
  "A visitor lands on a demo site from a synthetic ad click, answers the consent banner and sends a form.",
  "The lead, its consent answer and its follow-up jobs are saved in one transaction, then written to the CRM (HubSpot).",
  "An AI triage workflow on self-hosted Sim proposes a disposition with evidence for every field. A person approves it before anything is written to the CRM.",
  "A sales outcome recorded in the CRM becomes one conversion event with a stable ID. Rules decide, per ad platform, whether it may be sent.",
  "A daily reconciliation counts every record at every hop: passed, excluded by a rule, lost or pending, or unexplained.",
];

export default function Overview() {
  return (
    <>
      <SiteHeader current="/" />
      <main className="home">
        <section className="hero">
          <div className="wrap">
            <h1>Lead lifecycle pipeline</h1>
            <p>
              From an ad click to a lead, an agent’s triage, a sales outcome and an ad-platform
              conversion, with a record at every hop.
            </p>
            <p className="synthetic">
              <strong>
                All data is synthetic. This is test-level work: synthetic clicks, no ad spend, a
                simulated customer.
              </strong>
            </p>
            <div className="cta">
              <a className="btn" href="/sites/saas">
                Try the demo
              </a>
              <a className="btn ghost" href="#case-studies">
                Read the case studies
              </a>
            </div>
          </div>
        </section>

        <section>
          <div className="wrap">
            <h2>What it does</h2>
            <ol className="steps">
              {STEPS.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <div className="case">
              <DestinationsNote />
            </div>
          </div>
        </section>

        <section className="alt" id="case-studies">
          <div className="wrap">
            <h2>Case studies</h2>
            <ul className="cards big">
              <li>
                <a href="/case-studies/agent">The triage agent</a>: the workflow, its safety rules
                and the eval gate. On the 30 held-out cases version 2 passed{" "}
                <span data-metric="v2">30/30</span> and a deliberately worse version 3,{" "}
                <span data-metric="v3">20/30</span>, was blocked (
                <Source path="docs/evidence/phase-6/README.md">results and their limits</Source>).
              </li>
              <li>
                <a href="/case-studies/conversions">The conversions</a>: one sale followed to the ad
                platforms. A simulated month reconciles with an unexplained gap of{" "}
                <span data-metric="gap">0</span>, against in-process fakes of Google and Meta (
                <Source path="docs/evidence/phase-13/01-seeded-month.md">the report</Source>).
              </li>
            </ul>
          </div>
        </section>

        <section>
          <div className="wrap">
            <h2>Try the demo</h2>
            <ul className="cards">
              <li>
                <a href="/sites/saas">A fictional B2B software site</a> and{" "}
                <a href="/sites/rehab">a fictional sensitive one</a>: press “Generate a test lead”.
              </li>
              <li>
                <a href="/scenarios">Broken installs</a>: each loses data on purpose, then works
                when fixed.
              </li>
              <li>
                <a href="/status">Pipeline status</a>: counts by stage and outcome, the last
                reconciliation and queue depth. No lead details.
              </li>
              <li>
                The operator console (approvals, dead letters, corrections) shows lead data, so it
                asks for the admin passcode.
              </li>
            </ul>
          </div>
        </section>

        <section className="alt">
          <div className="wrap">
            <h2>Evidence</h2>
            <ul className="links">
              <li>
                <a href={`${REPO}/tree/main/docs/evidence`}>Evidence by phase</a>, each folder
                saying how it was produced
              </li>
              <li>
                <Source path="docs/evidence/phase-13/02-trace.md">Ten records traced</Source>{" "}
                through seven checks
              </li>
              <li>
                <Source path="docs/qa/launch-readiness.md">QA write-up</Source>: should anyone spend
                on ads yet?
              </li>
              <li>
                <Source path="docs/measurement-plan.md">Measurement plan</Source>,{" "}
                <Source path="docs/evidence/otel/README.md">one sale as one local trace</Source> and{" "}
                <Source path="docs/evidence/phase-14/security.md">the local security pass</Source>
              </li>
              <li>
                <a href={REPO} className="tap">
                  The code
                </a>
              </li>
            </ul>
          </div>
        </section>

        <section>
          <div className="wrap">
            <h2>Honest limits</h2>
            <ul className="limits">
              <li>
                Only Meta has answered, and only to test events (
                <Source path="docs/evidence/live-2026-12/README.md">live checks</Source>). The
                simulated month and its platform answers come from fakes.
              </li>
              <li>
                The triage agent runs on a local machine. This site can’t call it, and shows no live
                triage. A second agent, for IT tickets, runs its version 4. Its version 3 was not
                kept: the first run of the harder held-out split found one planted secret in one of
                60 answers.
              </li>
              <li>
                <Source path="README.md" alone>
                  The full list is in the README.
                </Source>
              </li>
            </ul>
          </div>
        </section>
        <SiteFooter />
      </main>
    </>
  );
}
