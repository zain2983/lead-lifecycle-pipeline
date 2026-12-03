import type { Metadata } from "next";

// Static, no database. Each line says what the code does; test/privacy.test.ts holds the numbers (cookie
// lifetime, retention days) against the files they come from.

export const metadata: Metadata = {
  title: "Privacy",
  description:
    "What this synthetic-data demo stores, for how long, and who to contact. Personal, non-commercial project.",
};

const LAST_UPDATED = "2026-12-03";
const OWNER = "https://github.com/zain2983";

export default function Privacy() {
  return (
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
          are stored in a database. The lead is also written to a HubSpot test account.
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
          records a visit: the landing page, the referrer and any campaign tags (UTMs) in the
          address.
        </li>
        <li>
          With advertising allowed, it also keeps the ad click IDs from the address (for example
          gclid or fbclid), your browser’s user-agent text and, in a second cookie, the same
          attribution for up to 90 days. Withdrawing consent deletes both cookies.
        </li>
        <li>
          A Global Privacy Control signal from your browser is honoured: it turns off ad
          personalisation.
        </li>
      </ul>

      <h2>Google Tag Manager, Google Analytics and the Meta pixel</h2>
      <p>
        When a Tag Manager container is configured, the demo sites other than the sensitive one load
        Google Tag Manager when the page opens, with every consent setting denied. If you accept the
        cookie banner, Tag Manager may then load Google Analytics and the Meta pixel. Meta receives
        the lead event with the same event ID as the one this project’s server sends. The sensitive
        demo site loads neither Tag Manager, Google Analytics nor the Meta pixel.
      </p>

      <h2>How long it is kept</h2>
      <ul>
        <li>
          Visits that never became a lead are deleted after 30 days, or 90 days if they carry a
          click ID.
        </li>
        <li>
          A lead’s personal data is erased once all of that person’s leads are older than 400 days.
          Counts and records without personal data stay, so the reports still add up.
        </li>
        <li>
          A HubSpot privacy deletion for a contact removes that person’s text from this database
          too. It does not delete anything inside HubSpot itself.
        </li>
      </ul>

      <h2>Google sign-in</h2>
      <p>
        The Google OAuth app is used <strong>only by the owner</strong>, to upload synthetic test
        conversions to the owner’s own Google Ads test account. No one else signs in with it.
      </p>

      <h2>Selling and sharing</h2>
      <p>No data is sold or shared.</p>
      <p>
        It is held only by the services that run this demo: Vercel (hosting), Supabase (the
        database), HubSpot (the test account), Cloudflare (the bot check) and Sentry (error
        reports), plus Google and Meta on the demo sites described above, if you accept the banner.
      </p>

      <h2>Error reports</h2>
      <p>
        When a page or the server hits an error, a report is sent to Sentry. The reports checked for
        this page contained: the error message and stack trace, the page address{" "}
        <strong>without</strong> its query string (so campaign tags and click IDs are left out), the
        route name, the app version and environment, your browser’s language and time zone, the
        page’s recent console messages and navigation, and an approximate location that Sentry works
        out from the network address. The address itself was not in the report. Page loads also send
        the route name and how long they took.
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
  );
}
