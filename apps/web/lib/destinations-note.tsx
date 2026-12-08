/**
 * What the public pages say about the four destinations (README.md says the same;
 * test/destinations-note.test.ts holds them together). Only Meta has received requests, all of them test events
 * (docs/evidence/live-2026-12).
 */
export function DestinationsNote() {
  return (
    <p data-destinations="">
      <strong>Four destinations are built.</strong> Google and Meta have test-level checks (Google
      validates a request before ingesting it; every Meta request carries a test event code). Meta
      has accepted test events, the deployed pipeline’s own among them. Google’s checks have run
      only against in-process fakes. Microsoft and TikTok are offline only: golden payloads, no
      account. Nothing has reached Google, Microsoft or TikTok.
    </p>
  );
}
