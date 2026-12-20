import { type Batch, batchFile, batchFingerprint, itemRecord } from "@repo/corrections/review";
import { ConsoleHeader } from "./console-header.tsx";
import { time } from "./views.tsx";

const NOTICES: Record<string, string> = {
  decided: "Decision saved. Nothing was sent or uploaded.",
  invalid: "That request wasn't complete: a name and the passcode are needed.",
  wrong_passcode: "Wrong passcode. Nothing changed.",
  not_found: "No such batch.",
  already_decided: "This batch was already decided. Nothing changed.",
  changed: "The batch changed since the page was shown. Nothing was decided: read it again.",
  nothing_to_decide: "A not-correctable batch records a fact: there is nothing to decide.",
};

const NEXT: Record<string, string> = {
  ui_file:
    "After approval: pnpm ops corrections export, upload the file in Google Ads, then uploaded.",
  data_manager: "After approval: pnpm ops corrections submit, later check.",
  microsoft_api: "After approval: pnpm ops corrections submit.",
  not_correctable: "Recorded only: this destination has no way to correct an event.",
};

function BatchSection({ batch }: { batch: Batch }) {
  const file = batchFile(batch);
  return (
    <section>
      <h2>
        {batch.destination} · {batch.path} · {batch.decision ?? "undecided"}
      </h2>
      <p>
        Batch <code>{batch.id}</code> · rules {batch.ruleVersion} · prepared {time(batch.createdAt)}
        {batch.decision && ` · ${batch.decision} by ${batch.approver} ${time(batch.decidedAt)}`}
        {batch.submittedAt && ` · submitted ${time(batch.submittedAt)}`}
        <br />
        {NEXT[batch.path]}
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Event</th>
              <th>Correction</th>
              <th>Status</th>
              <th>Original</th>
              <th>Why</th>
              <th>Confirmed</th>
            </tr>
          </thead>
          <tbody>
            {batch.items.map((item) => {
              const record = itemRecord(item.result);
              return (
                <tr key={item.id}>
                  <td>
                    <a href={`/console/deliveries/${item.conversionEventId}`}>
                      {item.conversionEvent.action} {item.conversionEventId.slice(0, 8)}
                    </a>
                    <br />
                    {time(item.conversionEvent.eventTime)}
                  </td>
                  <td>
                    {item.kind} ({item.reason})
                    {item.restatedValue &&
                      ` to ${item.restatedValue.toString()} ${item.currency} total`}
                  </td>
                  <td>
                    <strong>{item.status}</strong>
                    {record.row && <br />}
                    {record.row && "row in the file"}
                  </td>
                  <td>{record.original?.state}</td>
                  <td>{record.why}</td>
                  <td>
                    {record.confirmation?.by} ({record.confirmation?.kind}){" "}
                    <code>{record.confirmation?.evidenceRef}</code>
                    {record.confirmation?.note && <q>{record.confirmation.note}</q>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {file && (
        <>
          <p>
            Upload file <code>{batch.filePath?.split("/").pop()}</code>
          </p>
          <pre className="scroll">{file}</pre>
        </>
      )}
      {batch.decision === null && batch.path !== "not_correctable" && (
        <form method="post" action={`/api/console/corrections/${batch.id}`}>
          <input type="hidden" name="fingerprint" value={batchFingerprint(batch)} />
          <label>
            Your name
            <input name="approver" maxLength={80} required autoComplete="name" />
          </label>
          <label>
            Admin passcode
            <input name="passcode" type="password" required autoComplete="current-password" />
          </label>
          <button type="submit" name="decision" value="approve">
            Approve
          </button>
          <button type="submit" name="decision" value="reject">
            Reject
          </button>
        </form>
      )}
    </section>
  );
}

export function CorrectionsView({ batches, result }: { batches: Batch[]; result?: string }) {
  return (
    <>
      <ConsoleHeader current="/console/corrections" />
      <main className="console">
        <h1>Corrections</h1>
        <p>
          A batch is prepared by <code>pnpm ops corrections prepare</code> and waits here for a
          person. Approving sends nothing by itself. All data is synthetic.
        </p>
        {result && NOTICES[result] && <p role="status">{NOTICES[result]}</p>}
        {batches.length === 0 && <p>No batches.</p>}
        {batches.map((batch) => (
          <BatchSection key={batch.id} batch={batch} />
        ))}
      </main>
    </>
  );
}
