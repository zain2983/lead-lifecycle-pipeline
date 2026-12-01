/**
 * What the public pages say about the four destinations (README.md says the same;
 * test/destinations-note.test.ts holds them together). None of the four has received a request.
 */
export function DestinationsNote() {
  return (
    <p data-destinations="">
      <strong>Four destinations are built.</strong> Google and Meta have test-level checks (Google
      validates a request before ingesting it; every Meta request carries a test event code), run
      only against in-process fakes. Microsoft and TikTok are offline only: golden payloads, no
      account. Nothing has been sent to any of the four.
    </p>
  );
}
