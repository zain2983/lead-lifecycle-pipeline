import { ConsoleHeader } from "./console-header.tsx";
import type { DeadLetterPageData, DeliveryDetail } from "./deliveries.ts";
import { requestHash } from "./deliveries.ts";

export const time = (value: Date | null) => value?.toISOString().replace(".000Z", "Z") ?? "—";
const json = (value: unknown) => JSON.stringify(value, null, 2);
const delivery = (id: string) => `/console/deliveries/${id}`;

export function DeadLetterView({ dead, attention }: DeadLetterPageData) {
  return (
    <>
      <ConsoleHeader current="/console/dlq" />
      <main className="console">
        <h1>Dead letters</h1>
        <p>
          Read only. A job here ran out of retries, or failed in a way no retry fixes. After the
          cause is fixed: <code>pnpm ops replay --queue &lt;name&gt; --since &lt;time&gt;</code>.
          All data is synthetic.
        </p>
        <h2>Dead-lettered jobs ({dead.length})</h2>
        {dead.length === 0 ? (
          <p>None.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Queue</th>
                  <th>Dead-lettered</th>
                  <th>Job</th>
                  <th>Holds its key</th>
                  <th>Class</th>
                  <th>Error</th>
                  <th>Delivery</th>
                </tr>
              </thead>
              <tbody>
                {dead.map((job) => (
                  <tr key={`${job.queue}:${job.jobId}:${job.deadLetteredAt.getTime()}`}>
                    <td>{job.queue}</td>
                    <td>{time(job.deadLetteredAt)}</td>
                    <td>
                      <code>{job.jobId ?? "—"}</code>
                      <br />
                      {job.kind ?? "—"} · key {job.key ?? "—"} · retries {job.retries ?? "—"}
                    </td>
                    <td>{job.blocking ? "yes" : "no"}</td>
                    <td>{job.errorClass ?? "—"}</td>
                    <td>
                      {job.errorName ?? "—"}: {job.errorMessage ?? "no output"}
                    </td>
                    <td>
                      {job.events.length === 0
                        ? "no event recorded"
                        : job.events.map((id) => (
                            <a key={id} href={delivery(id)}>
                              {id.slice(0, 8)}
                            </a>
                          ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <h2>Rejected, partial and unknown deliveries ({attention.length})</h2>
        <p>
          These jobs finished, so nothing is in a queue. A rejected row is sent again only by{" "}
          <code>pnpm ops redeliver</code>.
        </p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Changed</th>
                <th>Destination</th>
                <th>State</th>
                <th>Reason</th>
                <th>Delivery</th>
              </tr>
            </thead>
            <tbody>
              {attention.map((row) => (
                <tr key={`${row.conversionEventId}:${row.destination}`}>
                  <td>{time(row.updatedAt)}</td>
                  <td>{row.destination}</td>
                  <td>{row.state}</td>
                  <td>{row.reason}</td>
                  <td>
                    <a href={delivery(row.conversionEventId)}>
                      {row.conversionEventId.slice(0, 8)}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    </>
  );
}

export function DeliveryDetailView({ event }: { event: DeliveryDetail }) {
  return (
    <>
      <ConsoleHeader current="/console/dlq" />
      <main className="console">
        <h1>Delivery</h1>
        <p>
          Read only. <a href="/console/dlq">Dead letters</a>. Requests and answers are shown as the
          ledger stores them: redacted.
        </p>
        <p>
          <strong>{event.action}</strong> ({event.tier}, recorded by {event.recordedBy}) at{" "}
          {time(event.eventTime)} · value {event.value?.toString() ?? "none"} {event.currency ?? ""}{" "}
          · rules {event.ruleVersion}
          <br />
          Event ID <code>{event.eventId}</code>
        </p>
        <h2>State</h2>
        <table>
          <thead>
            <tr>
              <th>Destination</th>
              <th>State</th>
              <th>Reason</th>
              <th>Rule</th>
              <th>Changed</th>
            </tr>
          </thead>
          <tbody>
            {event.deliveryStatuses.map((s) => (
              <tr key={s.destination}>
                <td>{s.destination}</td>
                <td>{s.state}</td>
                <td>{s.reason ?? "—"}</td>
                <td>{s.ruleVersion ?? "—"}</td>
                <td>{time(s.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h2>Attempts ({event.deliveryAttempts.length})</h2>
        {event.deliveryAttempts.map((a) => (
          <section key={a.id.toString()}>
            <h3>
              {a.destination} #{a.attemptNumber} · {a.mode} · {a.status}
            </h3>
            <p>
              HTTP {a.httpStatus ?? "none"} · class {a.errorClass ?? "—"} · platform request{" "}
              <code>{a.platformRequestId ?? "—"}</code> · {time(a.startedAt)} to{" "}
              {time(a.finishedAt)}
              <br />
              SHA-256 of the stored (redacted) request <code>{requestHash(a.requestRedacted)}</code>
            </p>
            <details>
              <summary>Request (redacted)</summary>
              <pre className="scroll">{json(a.requestRedacted)}</pre>
            </details>
            <details>
              <summary>Response</summary>
              <pre className="scroll">{a.response === null ? "No answer." : json(a.response)}</pre>
            </details>
          </section>
        ))}
        <h2>Status checks ({event.deliveryChecks.length})</h2>
        {event.deliveryChecks.map((c) => (
          <details key={c.id.toString()}>
            <summary>
              {time(c.checkedAt)} · check {c.checkNumber} · the platform's status{" "}
              {c.requestStatus ?? "none"} · {c.state} · HTTP {c.httpStatus ?? "none"}
            </summary>
            <pre className="scroll">{c.response === null ? "No answer." : json(c.response)}</pre>
          </details>
        ))}
      </main>
    </>
  );
}
