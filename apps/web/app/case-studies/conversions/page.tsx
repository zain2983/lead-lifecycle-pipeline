import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SiteHeader } from "../../../components/site-header.tsx";
import { DestinationsNote } from "../../../lib/destinations-note.tsx";

// Every number on this page comes from a file in the repo and links to it.
// test/case-study-conversions.test.ts compares the tables with those files and checks that each linked file
// exists. docs/case-studies/conversions/README.md is the Markdown twin: change both together.

export const metadata: Metadata = {
  title: "Case study: conversions you can account for",
  description:
    "A simulated business, one sale followed from the ad click to the ad platforms, and a daily reconciliation that explains every record. Test-level: synthetic clicks, no ad spend.",
};

const REPO = "https://github.com/zain2983/lead-lifecycle-pipeline/blob/main";
const ADR = "docs/adr";
const PHASE_13 = "docs/evidence/phase-13";
const MONTH = `${PHASE_13}/01-seeded-month.md`;
const TRACE = `${PHASE_13}/02-trace.md`;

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

const PATH: { name: string; text: string; exit?: string }[] = [
  {
    name: "Ad click",
    text: "The visitor lands with a click ID in the address: gclid (Google), fbclid (Meta), msclkid (Microsoft) or ttclid (TikTok).",
    exit: "A redirect that drops the query loses it here, with no error.",
  },
  {
    name: "Capture and consent",
    text: "The page holds the click ID in memory. It is stored on the device only after the visitor agrees.",
  },
  {
    name: "Form",
    text: "The lead, its consent answer and the CRM write job are saved in one transaction.",
    exit: "No stored session: the lead is still recorded.",
  },
  {
    name: "CRM stage change",
    text: "Weeks later a person moves the lead in HubSpot. In the demo a sales simulator does it, and is labelled so.",
    exit: "A stage set by other software is not a sales outcome.",
  },
  {
    name: "Conversion event",
    text: "One event with one stable ID, a value, and the time the change happened.",
  },
  {
    name: "Routing, per platform",
    text: "Send, wait, or withhold with one recorded reason.",
    exit: "Withheld: counted as a policy outcome, not a failure.",
  },
  {
    name: "Delivery ledger",
    text: "Every attempt and every status answer is appended as it came back.",
  },
  {
    name: "Daily reconciliation",
    text: "Every record at every hop is passed, excluded, lost or pending, or unexplained.",
  },
];

const STATES: { state: string; meaning: string }[] = [
  {
    state: "accepted",
    meaning:
      "The platform’s answer says it took the event. For Google, only after the status check.",
  },
  { state: "partial", meaning: "The platform processed part of the request." },
  { state: "rejected", meaning: "Refused, by the platform or by a local check before sending." },
  { state: "not_sent_policy", meaning: "Withheld by a rule. The reason is stored." },
  { state: "duplicate", meaning: "Recognised as already there." },
  { state: "pending", meaning: "Waiting: for a status, a click that is too recent, credentials." },
  { state: "unknown", meaning: "No answer. A timeout is never shown as failed or accepted." },
];

type Hop = [
  hop: string,
  destination: string,
  total: number,
  passed: number,
  excluded: number,
  lost: number,
  unexplained: number,
];

const HOPS: { label: string; row: Hop }[] = [
  { label: "Visit sent the form", row: ["sessions", "all", 190, 122, 68, 0, 0] },
  { label: "Lead has a CRM contact", row: ["leads", "all", 153, 136, 16, 1, 0] },
  { label: "Contact has a sales stage", row: ["hubspot_contacts", "all", 136, 82, 30, 24, 0] },
  { label: "CRM change became a conversion", row: ["stage_events", "all", 158, 121, 37, 0, 0] },
  { label: "Google: released", row: ["conversion_events", "google", 274, 119, 154, 1, 0] },
  { label: "Meta: released", row: ["conversion_events", "meta", 274, 67, 206, 1, 0] },
  { label: "Google: request taken", row: ["sent", "google", 119, 119, 0, 0, 0] },
  { label: "Meta: request taken", row: ["sent", "meta", 67, 62, 0, 5, 0] },
  { label: "Google: processed", row: ["platform_status", "google", 119, 114, 0, 5, 0] },
  { label: "Meta: processed", row: ["platform_status", "meta", 62, 62, 0, 0, 0] },
];

const WITHHELD: { destination: string; reason: string; count: number; meaning: string }[] = [
  {
    destination: "google",
    reason: "no_own_click_id",
    count: 98,
    meaning: "The click came from another platform.",
  },
  {
    destination: "meta",
    reason: "no_own_click_id",
    count: 136,
    meaning: "The click came from another platform.",
  },
  { destination: "google", reason: "no_click_id", count: 39, meaning: "No ad click ID captured." },
  { destination: "google", reason: "consent_denied", count: 6, meaning: "Sharing refused." },
  { destination: "google", reason: "consent_unspecified", count: 7, meaning: "No answer." },
  { destination: "meta", reason: "consent_denied", count: 10, meaning: "Sharing refused." },
  {
    destination: "meta",
    reason: "sensitive_website_event",
    count: 11,
    meaning: "A sensitive site sends Meta no website event.",
  },
  {
    destination: "google",
    reason: "repeat_submission",
    count: 4,
    meaning: "The same person sent the form again.",
  },
  {
    destination: "meta",
    reason: "repeat_submission",
    count: 6,
    meaning: "The same person sent the form again.",
  },
];

const INCIDENT: { date: string; state: string; google: string; meta: string; alert: string }[] = [
  { date: "2026-11-23", state: "healthy", google: "4/23", meta: "4/23", alert: "none" },
  { date: "2026-11-24", state: "healthy", google: "2/19", meta: "2/19", alert: "none" },
  { date: "2026-11-25", state: "healthy", google: "2/18", meta: "2/18", alert: "none" },
  { date: "2026-11-26", state: "broken", google: "17/17", meta: "17/17", alert: "both" },
  { date: "2026-11-27", state: "broken", google: "24/24", meta: "24/24", alert: "both" },
  { date: "2026-11-28", state: "healthy", google: "1/23", meta: "1/23", alert: "none" },
  { date: "2026-11-29", state: "healthy", google: "5/20", meta: "5/20", alert: "none" },
];

/** `test` is the name of the browser test in apps/web/e2e/broken-installs.spec.ts. */
const INSTALLS: { test: string; broken: string; fixed: string }[] = [
  {
    test: "a redirect that drops the query string loses the click",
    broken: "No click ID. Nothing to send.",
    fixed: "Click kept.",
  },
  {
    test: "a single-page app that starts tracking late loses the click",
    broken: "No click ID.",
    fixed: "Recovered from the browser’s navigation entry.",
  },
  {
    test: "a custom fetch submit that drops the hidden fields loses the click",
    broken: "No click ID and no session.",
    fixed: "The whole payload is sent.",
  },
  {
    test: "a second domain without link decoration loses the click",
    broken: "No click on the booking lead; a new session.",
    fixed: "Click and session carried across.",
  },
  {
    test: "consent: an unwired banner loses the answer; a rejection loses no lead",
    broken: "Accepted, but stored as unanswered. Withheld.",
    fixed: "Stored as granted. A rejection still records the lead.",
  },
  {
    test: "Global Privacy Control: ignored it is lost; detected it is honoured",
    broken: "Signal ignored; Meta would send.",
    fixed: "Signal stored; Meta is withheld.",
  },
  {
    test: "an ad-blocked pixel: only the server's record keeps the conversion",
    broken: "Pixel-only install: no lead, no event.",
    fixed: "The server holds the event under the browser’s event ID.",
  },
];

export default function ConversionsCaseStudy() {
  return (
    <>
      <SiteHeader current="/case-studies/conversions" />
      <main className="case">
        <h1>Conversions you can account for</h1>
        <p>
          <strong>The business is invented and all data is synthetic.</strong> This is test-level
          work: synthetic clicks, no ad spend, no campaign. Meta has a real dataset, which the
          server sends test events only; no Google Ads client account was opened. Platform answers
          below come from in-process fakes.
        </p>
        <DestinationsNote />
        <p>
          This study’s numbers were recorded with Google and Meta, before the other two were built.
          Microsoft and TikTok have their own offline evidence:{" "}
          <Source path={`${ADR}/0016-microsoft-ads-and-tiktok.md`}>decision record</Source>,{" "}
          <Source path="docs/evidence/phase-16/more-destinations.md">
            golden payloads and a seeded month with all four
          </Source>
          .
        </p>

        <h2>The problem (simulated)</h2>
        <p>
          A fictional business buys ads on Google and Meta. A visitor clicks, sends a form, and a
          salesperson records the outcome days or weeks later in the CRM. The ad platform can only
          be told if the click ID survives the whole trip.
        </p>
        <p>
          A broken install often raises no error. Forms still arrive. So the pipeline has to answer,
          for every record: did it arrive, and if not, why?
        </p>

        <h2>The path of one sale</h2>
        <ol className="flow">
          {PATH.map((step) => (
            <li key={step.name}>
              <strong>{step.name}</strong>
              <span>{step.text}</span>
              {step.exit && <em>{step.exit}</em>}
            </li>
          ))}
        </ol>
        <p>
          Sources:{" "}
          <Source path={`${ADR}/0010-browser-capture-and-the-lead-form.md`}>capture</Source>,{" "}
          <Source path="docs/signal-design.md">signal design</Source>,{" "}
          <Source path={`${ADR}/0005-routing-policy.md`}>routing policy</Source>.
        </p>

        <h2>Decisions</h2>

        <h3>Routing and consent</h3>
        <ul>
          <li>
            <strong>A missing session never blocks a conversion.</strong> A sales stage change in
            the CRM is recorded either way. A session only fills gaps and never overwrites a
            supplied value.
          </li>
          <li>
            <strong>A platform gets a conversion only on its own click ID.</strong> An email match
            alone routes nothing, so one channel does not claim another’s sale.
          </li>
          <li>
            <strong>Nothing is sent without granted consent.</strong> This is stricter than needed
            in places, and provisional for Google until a live consent test is run.
          </li>
          <li>
            <strong>Global Privacy Control.</strong> Meta’s limited-data mode needs a location. None
            is stored, so the event is withheld instead of sent with an invented one.
          </li>
          <li>
            <strong>One website lead per person per site.</strong> A repeat form submission is
            stored, and its conversion is withheld. This is our rule, counted per person and not per
            ad click.
          </li>
          <li>
            <strong>One reason per withheld event</strong>, with the rule version.
          </li>
        </ul>
        <p>
          <Source path={`${ADR}/0005-routing-policy.md`} alone>
            The rules, with the platform pages they rest on
          </Source>
        </p>

        <h3>One event ID, and deduplication</h3>
        <ul>
          <li>
            The ID is built from the lead and the action (plus the deal or booking for actions that
            repeat). No timestamp goes in, so a retry or a re-delivered webhook gives the same ID.
          </li>
          <li>
            The website lead reuses the ID the browser made at submit, so a pixel and a server event
            can be paired.
          </li>
          <li>
            It is sent to Meta and TikTok as <code>event_id</code> and to Google as{" "}
            <code>transactionId</code>. Microsoft takes no ID: a conversion is its click ID, goal
            name and time.
          </li>
          <li>An event time is never changed to get past a platform’s age limit.</li>
        </ul>
        <p>
          <Source path="packages/core/src/events.ts">Code</Source>,{" "}
          <Source path="docs/signal-design.md">signal design, sections 1 and 7</Source>. Meta
          deduplicated one browser and server pair in Test events (
          <Source path="docs/evidence/live-2026-12/README.md">live checks</Source>); the server half
          was sent by a one-off script. No other platform’s deduplication has been checked.
        </p>

        <h3>A ledger with honest outcomes</h3>
        <div className="scroll">
          <table>
            <caption>Delivery states</caption>
            <thead>
              <tr>
                <th scope="col">State</th>
                <th scope="col">Meaning</th>
              </tr>
            </thead>
            <tbody>
              {STATES.map((item) => (
                <tr key={item.state} data-state={item.state}>
                  <th scope="row">
                    <code>{item.state}</code>
                  </th>
                  <td>{item.meaning}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          A retry after a timeout carries the same event ID.{" "}
          <Source path="packages/destinations/delivery/test/delivery.test.ts">Tests</Source>,{" "}
          <Source path="docs/evidence/phase-11/README.md">chaos suite</Source> (a killed worker,
          timeouts, double replay; all against fakes).
        </p>

        <h3>Corrections, the way each platform allows</h3>
        <ul>
          <li>
            <strong>Google, partial refund:</strong> restate the new total under the original ID,
            and only if the original is recorded as accepted. An unknown ID would create a new
            conversion.
          </li>
          <li>
            <strong>Google, spam or test lead:</strong> the Data Manager API has no retraction. The
            pipeline prepares a file; a person approves it and uploads it.
          </li>
          <li>
            <strong>Meta and TikTok:</strong> no retraction or restatement. The item is marked not
            correctable.
          </li>
          <li>
            <strong>Microsoft:</strong> retract and restate through its API, built offline only.
          </li>
          <li>
            Late items are quarantined (a 54-day window). A lead score alone retracts nothing.
          </li>
        </ul>
        <p>
          <Source path={`${ADR}/0011-corrections.md`}>Decision record</Source>,{" "}
          <Source path="docs/evidence/phase-12/README.md">tests and the file</Source>. The file’s
          header row is unverified: the template downloads only inside an ad account.
        </p>

        <h3>The sensitive site</h3>
        <p>One demo site is a rehab clinic, so its rules are tighter.</p>
        <ul>
          <li>
            The only identifier Meta gets is its own click value: no email, phone, browser ID, IP or
            user agent.
          </li>
          <li>
            The only identifier Google gets is the click ID, and only because this demo site
            switches that on. A new sensitive site sends Google nothing.
          </li>
          <li>Outgoing names are neutral (“stage_3”) and values come from a fixed table.</li>
          <li>No website event goes to Meta, from the server or the pixel.</li>
        </ul>
        <p>
          <Source path={`${ADR}/0005-routing-policy.md`}>Rule R6</Source>. Whether Google’s customer
          data policy allows even a click-ID-only import for health is unverified. A real health
          advertiser would need that answered first.
        </p>

        <h2>The reconciliation</h2>
        <p>
          A simulated month, click dates 2026-11-01 to 2026-11-30, on local Postgres with fake
          destinations. <strong>Unexplained gap: 0.</strong> (
          <Source path={MONTH}>The full report</Source>)
        </p>
        <div className="scroll">
          <table>
            <caption>Seeded month, hop by hop</caption>
            <thead>
              <tr>
                <th scope="col">Hop</th>
                <th scope="col">Total</th>
                <th scope="col">Passed</th>
                <th scope="col">Excluded</th>
                <th scope="col">Lost or pending</th>
                <th scope="col">Unexplained</th>
              </tr>
            </thead>
            <tbody>
              {HOPS.map(({ label, row }) => {
                const [hop, destination, ...counts] = row;
                return (
                  <tr key={`${hop}-${destination}`} data-hop={hop} data-destination={destination}>
                    <th scope="row">{label}</th>
                    {["total", "passed", "excluded", "lost", "unexplained"].map((column, index) => (
                      <td key={column}>{counts[index]}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p>“Processed” is the fake’s answer. Synthetic clicks can’t be checked in an ad account.</p>
        <div className="scroll">
          <table>
            <caption>The largest and most telling policy exclusions</caption>
            <thead>
              <tr>
                <th scope="col">Platform</th>
                <th scope="col">Count</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {WITHHELD.map((item) => (
                <tr
                  key={`${item.destination}-${item.reason}`}
                  data-reason={item.reason}
                  data-destination={item.destination}
                >
                  <th scope="row">{item.destination}</th>
                  <td>{item.count}</td>
                  <td>
                    <code>{item.reason}</code>
                    <br />
                    {item.meaning}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          The gap can be other than 0. In the tests, a stage change with no queued job, or deleting
          the jobs, is reported as unexplained. (
          <Source path="apps/worker/test/month.test.ts">Test</Source>,{" "}
          <Source path={`${ADR}/0013-reconciliation-counting.md`}>counting rules</Source>)
        </p>

        <h3>The trace: one record at a time</h3>
        <p>
          The trace samples 10 records, accepted and missing, recent and old, and runs seven checks
          on each. In this run 6 failed no check. The other 4 first broke at “click ID captured” for
          the platform in question, and the report shows the policy reason beside it. A “?” means a
          check could not be made. It is not a pass: for example, Google action names need a
          configured account. (<Source path={TRACE}>Trace output</Source>)
        </p>

        <h2>The incident drill</h2>
        <p>
          A rehearsal on made-up traffic with local fakes. The ad link’s redirect started dropping
          the query string. The counts are conversions with no click ID, per platform.
        </p>
        <div className="scroll">
          <table>
            <caption>One run of the drill</caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Install</th>
                <th scope="col">Google</th>
                <th scope="col">Meta</th>
                <th scope="col">Alert</th>
              </tr>
            </thead>
            <tbody>
              {INCIDENT.map((day) => (
                <tr key={day.date} data-day={day.date}>
                  <th scope="row">{day.date}</th>
                  <td>{day.state}</td>
                  <td>{day.google}</td>
                  <td>{day.meta}</td>
                  <td>{day.alert}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul>
          <li>The unexplained gap stayed 0 every day. Nothing vanished: the reason changed.</li>
          <li>
            The alert went to a fake receiver. Detection takes up to one day: the job is daily.
          </li>
          <li>Root cause from the server log: on 2026-11-26, 22 of 22 ad visits lost the query.</li>
          <li>
            Verified after the fix: 0 of 50 ad visits lost the query on the next two days, and no
            alert fired.
          </li>
          <li>
            Damage: 41 leads and 67 conversions per platform on the two broken dates had no click
            ID. An estimated 58 of the 67 should have had one.
          </li>
        </ul>
        <p>
          <Source path="docs/qa/incident/README.md">Incident write-up</Source>,{" "}
          <Source path={`${PHASE_13}/incident/daily.txt`}>daily counts</Source>,{" "}
          <Source path={`${PHASE_13}/incident/access-log-excerpt.txt`}>server log</Source>,{" "}
          <Source path="docs/qa/launch-readiness.md">launch readiness: no-go</Source>
        </p>

        <h2>Broken installs, caught by tests</h2>
        <p>
          Seven browser tests. Each shows the loss, then the fix, and reads both from the database.
        </p>
        <div className="scroll">
          <table>
            <caption>Loss and fix</caption>
            <thead>
              <tr>
                <th scope="col">Test</th>
                <th scope="col">Broken</th>
                <th scope="col">Fixed</th>
              </tr>
            </thead>
            <tbody>
              {INSTALLS.map((item) => (
                <tr key={item.test} data-install="">
                  <th scope="row">{item.test}</th>
                  <td>{item.broken}</td>
                  <td>{item.fixed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          “Would send” here is a routing decision, not a delivery.{" "}
          <Source path="apps/web/e2e/broken-installs.spec.ts">Tests</Source>,{" "}
          <Source path="docs/evidence/phase-9/01-playwright.txt">a recorded run, 15 passed</Source>,{" "}
          <Source path="docs/qa/install-checklist.md">cases with no automated test</Source>.
        </p>

        <h2>Honest limits</h2>
        <ul>
          <li>
            Test-level. Synthetic clicks, synthetic people, no ad spend, a simulated sales team.
          </li>
          <li>
            Only Meta’s Conversions API has been called, with test events. Nothing has reached
            Google, Microsoft or TikTok, so their acceptance, error texts and processing reasons are
            unproven. (<Source path="docs/evidence/phase-10/README.md">Delivery evidence</Source>)
          </li>
          <li>What Google does when consent is refused or unanswered is untested.</li>
          <li>
            The tag manager container is hand-written; it was imported and published once, and its
            GA4 tags have not been checked. The hand-off to a second domain was checked live in
            headless Chromium; Safari and Firefox were not tested. An ad blocker can remove both Tag
            Manager and the click ID. (
            <Source path="docs/evidence/phase-9/README.md">Capture evidence</Source>)
          </li>
          <li>
            Slack and Better Stack alerts have never been connected, and no Sentry alert has been
            tested. The two timed diagnosis drills are not written, and no non-engineer has read the
            QA note yet. (<Source path={`${PHASE_13}/README.md`}>Reconciliation evidence</Source>)
          </li>
          <li>
            The reconciliation numbers come from hundreds of leads. A separate run of 50,000
            conversions measured throughput and the reconciliation’s cost, but against mock servers,
            so it says nothing about any platform’s speed or limits. (
            <Source path="docs/evidence/phase-14/load.md">Load results</Source>)
          </li>
          <li>
            One sale was traced end to end on this machine only (35 spans, nothing exported), and
            the HubSpot parts were checked against payloads recorded from a test account. (
            <Source path="docs/evidence/otel/README.md">Trace</Source>,{" "}
            <Source path="packages/crm-hubspot/fixtures/recorded/README.md">
              recorded payloads
            </Source>
            )
          </li>
          <li>
            Which action each platform should bid on is a written plan, checked against the ledger
            and not against any platform. (
            <Source path="docs/measurement-plan.md">Measurement plan</Source>)
          </li>
          <li>
            The simulator writes the rows the web app and webhook intake write. It is not the web
            app.
          </li>
          <li>
            The Salesforce adapter is offline only, with no live subscription. (
            <Source path="docs/salesforce-cdc.md">What is unproven</Source>)
          </li>
          <li>
            The seeded month and its trace used rule versions <code>routing-2</code> and{" "}
            <code>recon-2</code>. The incident drill’s files are from an earlier run under{" "}
            <code>routing-1</code> and <code>recon-1</code>.
          </li>
        </ul>
      </main>
    </>
  );
}
