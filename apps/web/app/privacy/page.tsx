import type { Metadata } from "next";
import { SiteHeader } from "../../components/site-header.tsx";

// Static, no database. Each line says what the code does; test/privacy.test.ts holds the numbers (cookie
// lifetime, retention days) against the files they come from.

export const metadata: Metadata = {
  title: "Privacy",
  description:
    "What this synthetic-data demo stores, for how long, and who to contact. Personal, non-commercial project.",
};

const LAST_UPDATED = "2026-12-09";
const OWNER = "https://github.com/zain2983";

export default function Privacy() {
  return (
    <>
      <SiteHeader />
      <main className="case">
        <h1>Privacy</h1>
        <p>
          Last updated: <time dateTime={LAST_UPDATED}>{LAST_UPDATED}</time>
        </p>

        <h2>What this is</h2>
        <p>
          This is a personal, non-commercial demo project. It uses{" "}
          <strong>synthetic (made-up) data only</strong>. Please don’t enter real personal
          information: the form only accepts reserved example email addresses and fictional phone
          numbers.
        </p>

        <h2>What the demo form stores</h2>
        <ul>
          <li>
            When you send the demo form, the fields you submit, your consent answer and a session ID
            are stored in a database. The session ID is there only if you allowed analytics or
            advertising. Hashed copies of the email and phone are stored too.
          </li>
          <li>
            The form also carries the page address and any campaign tags (UTMs) in it, which are
            stored with the lead.
          </li>
          <li>
            Ad click IDs (for example gclid or fbclid) and the values of Meta’s cookies are stored
            only if you allowed advertising and your browser sent no Global Privacy Control signal.
            Otherwise the server drops them, from the stored page addresses too.
          </li>
          <li>
            The lead is also written to a HubSpot test account, with your consent answer and, under
            the same rule, those click IDs and cookie values.
          </li>
          <li>The form runs a bot check (Cloudflare Turnstile) before it accepts a submission.</li>
          <li>
            Requests to the form and the visit endpoint are counted per network address to limit
            abuse. The address is stored only as a keyed hash, in a short-lived counter.
          </li>
        </ul>

        <h2>Cookies and visit records</h2>
        <ul>
          <li>
            The consent banner stores your answer in a cookie named{" "}
            <code>llp_consent_&lt;site&gt;</code>. Analytics and advertising are off until you allow
            them.
          </li>
          <li>
            With analytics or advertising allowed, the site sets a first-party session cookie and
            records a visit: the referrer (without its query string) and any campaign tags in the
            address.
          </li>
          <li>
            With advertising allowed and no Global Privacy Control signal, the visit also keeps the
            landing page, the ad click IDs, the values of Meta’s cookies if present and your
            browser’s user-agent text.
          </li>
          <li>
            With advertising allowed and no Global Privacy Control signal, a second cookie keeps the
            attribution for up to 90 days, and links to this demo’s booking site carry the click IDs
            and session ID across.
          </li>
          <li>
            Withdrawing advertising consent deletes the attribution cookie; withdrawing both deletes
            the session cookie too. Cookies set by Google’s or Meta’s own scripts are not deleted by
            this site.
          </li>
          <li>
            A Global Privacy Control signal from your browser is honoured: it turns off ad
            personalisation, no attribution cookie is kept and no link is decorated, the server
            stores no click ID or Meta cookie value from that request, and it sends Meta nothing
            about your lead.
          </li>
        </ul>

        <h2>Google Tag Manager, Google Analytics and the Meta pixel</h2>
        <p>
          When a Tag Manager container is configured, the demo sites other than the sensitive one
          load Google Tag Manager from Google when the page opens, with every consent setting
          denied. The sensitive demo site loads neither Tag Manager, Google Analytics nor the Meta
          pixel.
        </p>
        <ul>
          <li>
            <strong>Google Analytics</strong>, only if you allow analytics: set up to send page
            views (the page path) and a lead event with the form’s name and the event ID. These tags
            have not been checked live.
          </li>
          <li>
            <strong>Meta pixel</strong>, only if you allow advertising, send the form, and the
            server answers that it would send this lead to Meta. It sends a lead event with the same
            event ID as the one this project’s server sends. The container gives it no name, email
            or phone. Meta’s script itself can see what a browser shows any such script, such as the
            page address, your network address, your user agent and Meta’s cookies. The pixel’s
            events carry no test code.
          </li>
        </ul>

        <h2>What this project’s server sends to Meta</h2>
        <p>
          The server sends an event for a form lead, or for a later sales stage recorded in the CRM,
          only if advertising was allowed, the lead has a Meta click ID, no Global Privacy Control
          signal was seen and the routing rules’ other checks pass (for example, not a repeat or too
          old). Every such request carries a test event code. It holds:
        </p>
        <ul>
          <li>the event’s name, time, ID and, where there is one, a value in a currency;</li>
          <li>SHA-256 hashes of the email and phone, never the plain text;</li>
          <li>Meta’s click value (fbc) and browser ID (fbp), where there are any;</li>
          <li>
            for the form lead, your browser’s user-agent text and the page address with its click
            IDs and campaign tags.
          </li>
        </ul>
        <p>
          It holds no name, company, message or network address. For the sensitive demo site, no
          form event is sent. A later sales stage of one of its leads can be sent, with a neutral
          name, a value from a fixed table and no identifier but the click value.
        </p>

        <h2>How long it is kept</h2>
        <ul>
          <li>
            Visits that never became a lead are deleted after 30 days, or 90 days if they carry a
            click ID.
          </li>
          <li>
            A lead’s personal data is erased once all of that person’s leads are older than 400
            days. Counts and records without personal data stay, so the reports still add up.
          </li>
          <li>
            A HubSpot privacy deletion for a contact removes that person’s text from this database
            too. It does not delete anything inside HubSpot itself.
          </li>
        </ul>

        <h2>Google Ads and Google sign-in</h2>
        <p>
          The server’s upload of conversions to Google Ads is built but{" "}
          <strong>not connected</strong>: the deployed demo has no Google credentials, and nothing
          has ever been uploaded. If it is connected, the Google OAuth app is for use{" "}
          <strong>only by the owner</strong>, to upload synthetic test conversions to the owner’s
          own Google Ads test account.
        </p>

        <h2>The triage assistant</h2>
        <p>
          The hosted demo does not run it. When the owner runs it on their own computer, a lead’s
          details from the HubSpot test account, including its message, go through a self-hosted Sim
          workflow to Google’s Gemini API, which proposes a label. The message is not redacted
          first. Nothing is written back to the CRM until a person approves it. On Gemini’s free
          tier, Google may use what it receives to improve its products.
        </p>

        <h2>Selling and sharing</h2>
        <p>No data is sold. It goes only where this page says.</p>
        <p>
          It is held only by the services that run this demo: Vercel (hosting), Supabase (the
          database), GitHub (runs the background jobs), HubSpot (the test account), Cloudflare (the
          bot check) and Sentry (error reports), plus Google and Meta as described above.
        </p>

        <h2>Error reports</h2>
        <p>
          When a page, the server or a background job hits an error, a report is sent to Sentry. Log
          lines are sent too: a page’s warnings and errors, and the server’s and background jobs’
          messages, which are written to carry IDs and codes. The reports checked for this page
          contained: the error message and stack trace, the page address <strong>without</strong>{" "}
          its query string (so campaign tags and click IDs are left out), the route name, the app
          version and environment, your browser’s language and time zone, the page’s recent console
          messages and navigation, and an approximate location that Sentry works out from the
          network address. The address itself was not in the report. Page loads also send a short
          session record, and a sample of them the route name and how long they took.
        </p>
        <p>
          They contained no form contents, cookies, request headers or request bodies, and no name,
          email or user ID. The site is set not to collect them.
        </p>

        <h2>Contact</h2>
        <p>
          Contact the owner through <a href={OWNER}>their GitHub profile</a>.
        </p>
      </main>
    </>
  );
}
